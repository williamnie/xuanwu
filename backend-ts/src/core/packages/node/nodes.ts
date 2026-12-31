import { type Collaborate, checked, COLLABORATE, unknown, unsent } from "../../collaboration/wire.ts";
import { chinese, fixed } from "../../words.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TObject, Type } from "typebox";
import { createBoundedEventStream } from "../../../http/boundedEventStream.ts";
import { parseUpstreamMessages } from "../../../http/nodes/nodesApi.ts";
import { NodeHub } from "../../../nodes/hub.ts";
import { NODE_HEARTBEAT_MS, NODE_HELLO_PATH, NODE_MESSAGES_PATH, NODE_PROTOCOL_VERSION, NODE_STREAM_PATH } from "../../../nodes/protocol.ts";
import type { Device, Devices } from "../../app/devices.ts";
import { MINUTE } from "../../clock.ts";
import type { Receipt } from "../../journal.ts";
import type { Used } from "../../model.ts";
import type { ReviewLink, ReviewReceipt, ReviewTask } from "../delivery/reviewTypes.ts";
import { type Action, levelOf, type Log, type Package, type Worker } from "../../package.ts";
import { MOST, several, withIssueImages } from "../code.ts";
import type { RunSteps } from "../codeSteps.ts";
import type { FileRules } from "../files.ts";
import type { Projects } from "../projects/book.ts";
import { shorten, type Repo } from "../projects/repos.ts";
import { projectAgents } from "../projects/execution.ts";
import type { Answer } from "../remote/ear.ts";
import type { Site } from "../remote/remote.ts";
import type { Working } from "../sessions.ts";
import { filesIn, inside } from "../../skills.ts";
import { Busy, Refused } from "../../turn.ts";
import { type About, CHUNK, type Hands } from "./hands.ts";
import type { AboutAsk, EarAsk, JobAsk, JobNews, RunAnswer, RunAsk } from "./node.ts";
import { INSPECT_METHOD, INSPECT_TIMEOUT, type InspectResult, inspectAnswer, inspectFailure, inspectLink, isInspectAsk } from "./deliveryWire.ts";
import { canTakeChanges, remoteChangeClient } from "./remoteChangeClient.ts";
import { REVIEW_START, REVIEW_STATUS, REVIEW_STOP, isReviewReceipt, isReviewStart, reviewStart } from "./deliveryReviewWire.ts";
import { deliveryClient } from "./deliveryClient.ts";
export interface NodesOptions { dir: string; devices: Devices; hands: Hands; rules(): FileRules; used(used: Used): void; changed(): void;
  /** 项目名对着哪台的哪个目录、主人定的做法。插件拔掉了就不返回。 */ projects?(): Projects | undefined;
  /** 一台电脑同时最多几个代码活。 */ most?(machine: string): number }
type Args = Record<string, any>;
type Job = Parameters<Worker["start"]>[0];
interface Live { job: Job; node: string; ref: string; /** 在哪个目录里干。重启过的不知道。 */ project?: string; /** 派的时候说的，没送到就照它重送。玄武重启过就没有了。 */ ask?: JobAsk; off(): void; told?: ReturnType<typeof setTimeout> }
/** 哪个动作、哪个活是在哪台做的。ref 是这一趟的编号，那台重启过就换新的。 */
interface Book { acts: Array<[act: string, node: string, call: string]>; jobs: Record<string, { node: string; ref: string; uploading?: boolean }> }
export const HERE = "本机";
const SKILL_MOST = 20_000_000;
const CODE = ["code", "code_look"];
/** 别的电脑隔多久扫一遍有哪些仓库。别的情况 20 秒问一次。 */
const SCAN = 30 * MINUTE;
const text = (error: unknown) => error instanceof Error ? error.message : String(error);
/**
 * 别的电脑。它们主动连过来，这里只管把动作和活送到写明的那一台，把过程和结果接回来。
 * 要不要做、谁点过头，跟在本机做一样，都先过关口。
 */
export class Nodes {
  private readonly hub = new NodeHub();
  private readonly abouts = new Map<string, About>();
  private readonly connections = new Map<string, symbol>();
  private readonly live = new Map<string, Live>();
  private readonly active = new Map<string, string[]>();
  private readonly file: string;
  private readonly book: Book;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly scanned = new Map<string, number>();
  private closed = false;
  constructor(private readonly o: NodesOptions) {
    this.file = join(o.dir, "nodes.json");
    this.book = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) as Book : { acts: [], jobs: {} };
    this.hub.onHello((id, active) => this.active.set(id, active));
    this.hub.onStatusChange((id, online) => { if (!online) this.left(id); });
    this.timer = setInterval(() => { for (const id of this.hub.onlineNodeIDs()) void this.ask(id, Date.now() - (this.scanned.get(id) ?? 0) >= SCAN); }, 20_000);
  }
  private all(): Device[] { return this.o.devices.all().filter(device => device.kind === "node"); }
  private nameOf(id: string): string { return this.o.devices.all().find(one => one.id === id)?.name ?? "撤掉的那台"; }
  online(id: string): boolean { return this.hub.isOnline(id); }
  /** 连着，而且已经说过自己有什么。 */
  ready(name: string): boolean { const one = this.all().find(device => device.name === name); return !!one && this.online(one.id) && this.abouts.has(one.id); }
  /** 断开一台，它会自己再连。 */
  drop(name: string): void { const one = this.all().find(device => device.name === name); if (one) this.hub.disconnect(one.id); }
  // —— 连接 ——
  /** 凭据由门核对过才到这里。 */
  async answer(request: Request, path: string, device: Device): Promise<Response> {
    if (request.method === "GET" && path === NODE_STREAM_PATH) return this.stream(request.signal, device);
    if (request.method !== "POST") return Response.json({ message: "没有这个地址" }, { status: 404 });
    const body = await request.json() as Record<string, unknown>;
    if (path === NODE_MESSAGES_PATH) {
      const allowed = this.releases.guard(device.id, body);
      return Response.json(allowed === undefined ? { acks: this.hub.receive(device.id, parseUpstreamMessages(body)) } : { allowed });
    }
    if (path !== NODE_HELLO_PATH) return Response.json({ message: "没有这个地址" }, { status: 404 });
    if (body.protocol !== NODE_PROTOCOL_VERSION) return new Response("两边的版本对不上，把那台电脑上的玄武更新一下", { status: 409 });
    this.hub.reportHello(device.id, Array.isArray(body.active_runs) ? body.active_runs.filter(one => typeof one === "string") : []);
    return Response.json({ node_id: device.id, name: device.name, protocol: NODE_PROTOCOL_VERSION, private_network: true });
  }
  private stream(signal: AbortSignal, device: Device): Response {
    let beat: ReturnType<typeof setInterval> | undefined, detach: (() => void) | undefined;
    const out = createBoundedEventStream({ signal, maxBufferBytes: 8 * CHUNK, onClose: () => { clearInterval(beat); detach?.(); } });
    if (out.write(": connected\n\n")) {
      detach = this.hub.attach(device.id, { write: frame => out.write(frame), close: () => out.close() });
      beat = setInterval(() => out.write(": heartbeat\n\n"), NODE_HEARTBEAT_MS);
      this.joined(device.id);
    }
    return new Response(out.stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" } });
  }
  /** 连上了：问它有什么，把两边在跑的活对一遍。 */
  private joined(id: string): void {
    this.connections.set(id, Symbol());
    this.abouts.delete(id);
    const active = new Set(this.active.get(id));
    for (const one of [...this.live.values()].filter(live => live.node === id)) {
      if (this.book.jobs[one.job.id]?.uploading) continue;
      clearTimeout(one.told); one.told = undefined;
      if (active.has(one.ref)) one.job.progress(`${this.nameOf(id)} 连回来了`);
      else this.again(one);
    }
    // 断着的时候叫停过的，现在停。
    for (const ref of active) if (!this.live.has(ref)) void this.hub.request(id, "core.stop", { ref }).catch(() => undefined);
    void this.ask(id);
  }
  private left(id: string): void {
    this.connections.delete(id);
    const cached = this.abouts.get(id);
    if (cached?.delivery) {
      const { delivery: _expired, ...about } = cached;
      this.abouts.set(id, about);
    }
    if (this.closed) return;
    for (const one of this.live.values()) if (one.node === id) {
      // 传图时还没有派活，不能记成已经开工，否则重试会去续一个不存在的会话。
      if (this.book.jobs[one.job.id]?.uploading) continue;
      one.job.progress(`${this.nameOf(id)} 没连着，活可能还在那边跑，等它连回来`);
      one.told ??= setTimeout(() => one.job.note?.(`${this.nameOf(id)} 断开十分钟了，还没连回来。活可能还在那边跑，连回来会接着报`), 10 * MINUTE);
    }
    this.o.changed();
  }
  private async ask(id: string, scan = true, probe?: string): Promise<About | undefined> {
    const generation = this.connections.get(id);
    const book = this.o.projects?.(), name = this.nameOf(id), folders = probe ? [] : scan ? book?.folders(name) : undefined;
    const manual = probe ? [probe] : scan ? book?.manualFolders(name) : undefined;
    const got = await this.hub.request(id, "core.about", { folders, manual, block: this.o.rules().block ?? [] } satisfies AboutAsk).catch(() => undefined) as About | undefined;
    if (!got || this.closed || !generation || generation !== this.connections.get(id) || !this.all().some(one => one.id === id)) return;
    if (probe) return got;
    const { repos, manualChecked, ...about } = got;
    if (repos) this.scanned.set(id, Date.now());
    if (book && folders && repos && book.report(name, about.home, repos, folders, manualChecked ? manual : [])) this.o.changed();
    if (JSON.stringify(about) === JSON.stringify(this.abouts.get(id))) return;
    this.abouts.set(id, about);
    this.o.changed();
  }
  /** 看看这台有哪些仓库。别的电脑平时半小时扫一遍，all 是现在就都问。 */
  survey(all = false): void {
    const book = this.o.projects?.();
    if (!book) return;
    const folders = book.folders(HERE), manual = book.manualFolders(HERE);
    if (book.report(HERE, this.o.hands.home, this.o.hands.repos(folders, manual), folders, manual)) this.o.changed();
    if (all) for (const id of this.hub.onlineNodeIDs()) void this.ask(id);
  }
  /** 只接受选中电脑核实的确切目录。旧节点不支持检查时，不能改用本机。 */
  async projectFolder(machine: string, folder: string): Promise<Repo | undefined> {
    const { node } = this.pick({ machine }), hands = this.o.hands;
    const got = node ? await this.ask(node.id, true, folder) : { home: hands.home, repos: hands.repos([], [folder]), manualChecked: true };
    if (!got?.manualChecked || !got.home || node && this.nameOf(node.id) !== machine) return;
    const path = shorten(folder, got.home);
    const repo = got.repos?.find(row => shorten(row.path, got.home) === path);
    return repo && { ...repo, path };
  }
  /** 那台还派不派得下。派不下就说为什么。 */
  room(name: string): string | undefined {
    const node = this.all().find(one => one.name === name), most = this.o.most?.(name) ?? MOST;
    const count = name === HERE ? this.o.hands.busy() : [...this.live.values()].filter(one => one.node === node?.id && CODE.includes(this.kinds.get(one.job.id) ?? "")).length;
    return count >= most ? `${name === HERE ? "" : `${name} 上`}已经有${several(count)}个代码活在跑了，等一个做完再派` : undefined;
  }
  /** 能派的 AI，几台上一样的只算一个。 */
  kindsOf() { return projectAgents([HERE, ...this.all().map(one => one.name)], name => this.aboutOf(name)?.coders); }
  /** 能干活的电脑。 */
  machines(): Array<{ name: string; online: boolean }> { return [{ name: HERE, online: true }, ...this.all().map(one => ({ name: one.name, online: this.online(one.id) }))]; }
  /** 现在连着的每一台，问得到主人自己在上面开的会话。 */
  sites(): Site[] {
    return [{ name: HERE, id: "local", commitEvidence: true, createdFileEvidence: true, ask: ask => this.o.hands.ear.ask(ask) }, ...this.all().filter(one => this.online(one.id)).map(({ id, name }): Site => ({
      id, name, commitEvidence: this.abouts.get(id)?.delivery?.commitEvidence, createdFileEvidence: this.abouts.get(id)?.delivery?.createdFileEvidence,
      transfer: (path, active) => this.transfer(path, undefined, id, () => {}, active),
      ask: (ask, ms = MINUTE) => this.hub.request(id, "core.ear", { ask, block: this.o.rules().block ?? [] } satisfies EarAsk, ms) as Promise<Answer>,
    }))];
  }
  /** 从指定设备取 Git 事实。旧节点没有能力时不改用通用命令。 */
  async inspectTarget(input: unknown, signal?: AbortSignal, log: Log = () => undefined): Promise<InspectResult> {
    if (!isInspectAsk(input)) return this.o.hands.inspectTarget(input, log, signal);
    const link = inspectLink(input), id = input.nodeId;
    if (signal?.aborted) return inspectFailure(link, "timeout");
    const rules = this.o.rules();
    const ask = { ...input, block: [...rules.block ?? [], ...input.block] };
    if (!isInspectAsk(ask)) return inspectFailure(link, "denied");
    if (id === "local") return await this.o.hands.inspectTarget(ask, log, signal, { allow: rules.allow });
    if (this.closed || !this.all().some(one => one.id === id) || !this.online(id)) return inspectFailure(link, "offline");
    const generation = this.connections.get(id), capability = this.abouts.get(id)?.delivery;
    if (!generation || capability?.v !== 1 || !Array.isArray(capability.inspect) || !capability.inspect.includes(ask.kind)) return inspectFailure(link, "unsupported");
    try {
      const result = await this.hub.request(id, INSPECT_METHOD, ask, INSPECT_TIMEOUT);
      if (signal?.aborted) return inspectFailure(link, "timeout");
      if (generation !== this.connections.get(id) || !this.all().some(one => one.id === id)) return inspectFailure(link, "offline");
      return inspectAnswer(result, ask) ? result : inspectFailure(link, "unknown");
    } catch (error) {
      const why = text(error);
      return inspectFailure(link, why.startsWith("unknown method") ? "unsupported" : /is offline|channel closed/.test(why) ? "offline" : /did not answer/.test(why) ? "timeout" : "unknown");
    }
  }
  async startReview(task: ReviewTask): Promise<ReviewReceipt> {
    const { link } = task;
    const current = this.o.rules, args = reviewStart(task, current().block ?? []);
    if (!isReviewStart(args) || (task.localReviewer && link.nodeId !== "local")) return { link, state: "failed", reason: "评审的版本或范围有误" };
    if (link.nodeId === "local") return await this.o.hands.startReview(args, () => undefined, current, task.localReviewer);
    const capability = this.abouts.get(link.nodeId)?.delivery;
    if (!this.online(link.nodeId) || !this.all().some(one => one.id === link.nodeId)) return { link, state: "failed", reason: "那台电脑没连着" };
    if (capability?.v !== 1 || capability.plainReview !== true || capability.attemptReceipts !== true || !Array.isArray(capability.readOnly) || !capability.readOnly.length) return { link, state: "failed", reason: "这台电脑还不能接独立评审，请核对节点版本和只读能力" };
    if (task.deep && (capability.deepReview !== true || !capability.readOnly.includes("codex")))
      return { link, state: "failed", reason: "那台电脑还不能用 Codex 只读深度评审，请核对节点版本和 Codex 可用性" };
    return await this.reviewRequest(link, REVIEW_START, args, 2 * INSPECT_TIMEOUT);
  }
  async reviewStatus(link: ReviewLink): Promise<ReviewReceipt> {
    return link.nodeId === "local" ? this.o.hands.reviewStatus(link) : await this.reviewRequest(link, REVIEW_STATUS, { v: 1, link });
  }
  async stopReview(link: ReviewLink): Promise<ReviewReceipt> {
    return link.nodeId === "local" ? this.o.hands.stopReview(link) : await this.reviewRequest(link, REVIEW_STOP, { v: 1, link });
  }
  private async reviewRequest(link: ReviewLink, method: string, args: unknown, timeout = INSPECT_TIMEOUT): Promise<ReviewReceipt> {
    const result = await this.deliveryCall(link.nodeId, method, args, timeout);
    return isReviewReceipt(result, link) ? result : { link, state: "unknown" };
  }
  private async deliveryCall(id: string, method: string, args: unknown, timeout: number) {
    const generation = this.connections.get(id);
    const matches = () => !this.closed && generation === this.connections.get(id) && this.all().some(one => one.id === id);
    if (generation && matches()) {
      const result = await this.hub.request(id, method, args, timeout).catch(() => undefined);
      if (matches()) return result;
    }
  }
  readonly collaborate: Collaborate = async command => {
    const id = command.link.nodeId;
    if (id === "local") return this.o.hands.collaborate(command);
    if (!this.online(id) || !this.connections.has(id)) return unknown(command);
    if (this.abouts.get(id)?.delivery?.collaboration?.v !== 1) return unsent(command);
    return checked(command, await this.deliveryCall(id, COLLABORATE, command, 4000));
  };
  readonly remoteChanges = remoteChangeClient((...args) => this.deliveryCall(...args), (id, send) => canTakeChanges(this.online(id) && this.connections.has(id) ? this.abouts.get(id) : undefined, send));
  readonly changePath = (id: string, cwd: string) => this.shortOn(id === "local" ? HERE : this.nameOf(id), cwd) ?? cwd;
  readonly changeDefaults = ({ nodeId, cwd }: { nodeId: string; cwd: string }) => this.usual(nodeId === "local" ? HERE : this.nameOf(nodeId), cwd);
  private changeNode?: (job: string) => string | undefined;
  bindChangeNode(lookup: (job: string) => string | undefined) { this.changeNode = lookup; }
  private jobNode(job: string) { return job ? this.changeNode?.(job) ?? this.book.jobs[job]?.node : undefined; }
  async steps(job: string): Promise<RunSteps> {
    const known = this.jobNode(job), node = known && this.o.devices.all().find(one => one.id === known);
    if (!known || known === "local") return await this.o.hands.steps(job);
    if (!node) throw new Refused("做那个活的电脑已经撤掉了，过程看不了");
    if (!this.online(node.id)) throw new Refused(`${node.name} 没连着，过程存在那台上，连上再看`);
    try { return await this.hub.request(node.id, "core.steps", { job, block: this.o.rules().block ?? [] }, 9000) as RunSteps; }
    catch (error) {
      const why = text(error);
      throw new Refused(why.startsWith("unknown method") ? `${node.name} 上的玄武是老版本，更新以后才看得到过程` : /did not answer|is offline/.test(why) ? `${node.name} 没回音，过一会儿再看` : why);
    }
  }
  refresh(): void {
    const good = new Set(this.all().map(device => device.id));
    for (const one of [...this.live.values()]) if (!good.has(one.node)) {
      if (this.online(one.node)) void this.hub.request(one.node, "core.stop", { ref: one.ref }).catch(() => undefined);
      this.over(one);
      one.job.finish(false, "那台电脑撤掉了，活断了");
    }
    for (const id of new Set([...this.hub.onlineNodeIDs(), ...this.abouts.keys()])) if (!good.has(id)) { this.abouts.delete(id); setTimeout(() => this.hub.disconnect(id), 50); }
  }
  /** 玄武关机。那边的活接着干，开机后接回来。 */
  close(): void {
    this.closed = true;
    this.o.hands.closeReviews();
    this.o.hands.closeEffects();
    clearInterval(this.timer);
    for (const one of this.live.values()) { one.off(); clearTimeout(one.told); }
    for (const id of this.hub.onlineNodeIDs()) this.hub.disconnect(id);
  }
  private save(): void {
    this.book.acts = this.book.acts.slice(-500);
    this.book.jobs = Object.fromEntries(Object.entries(this.book.jobs).slice(-500));
    writeFileSync(`${this.file}.new`, JSON.stringify(this.book));
    renameSync(`${this.file}.new`, this.file);
  }
  // —— 是哪一台 ——
  /** 看写明的是哪台。空的是本机。 */
  private pick(args: Args): { node?: Device; rest: Args } {
    const { machine, ...rest } = args;
    const [agent, where] = String(rest.agent ?? "").replace(/^@/, "").split("@");
    if (where) rest.agent = agent;
    const known = this.jobNode(String(rest.job ?? rest.continue ?? "").trim().toUpperCase());
    const said = String(machine ?? where ?? "").trim();
    if (rest.job ?? rest.continue) {
      const node = known ? this.o.devices.all().find(one => one.id === known) : undefined;
      if (known && known !== "local" && !node) throw new Refused("做那个活的电脑已经撤掉了");
      if (said && said !== (node?.name ?? HERE)) throw new Refused(`${rest.job ?? rest.continue} 是在 ${node?.name ?? HERE} 上做的，换一台接不了`);
      return { node, rest };
    }
    if (!said || said === HERE) return { rest };
    const node = this.all().find(one => one.name === said);
    if (!node) throw new Refused(`没有叫 ${said} 的电脑，有：${[HERE, ...this.all().map(one => one.name)].join("、")}`);
    return { node, rest };
  }
  changeTarget(args: Record<string, unknown>): { nodeId: string; cwd: string } {
    const { node, rest } = this.pick(this.spot(args));
    if (typeof rest.project !== "string" || !rest.project) throw new Refused("请先明确要改哪个项目");
    return { nodeId: node?.id ?? "local", cwd: rest.project };
  }
  private readonly releases = deliveryClient({
    hands: () => this.o.hands, projects: () => this.o.projects?.(), block: () => this.o.rules().block ?? [],
    device: name => name === HERE ? "local" : this.all().find(one => one.name === name)?.id,
    resolve: (id, root) => { const machine = id === "local" ? HERE : this.all().find(one => one.id === id)?.name; return machine ? { machine, path: this.shortOn(machine, root) ?? root } : undefined; },
    connection: id => { const generation = this.connections.get(id); return generation && this.all().some(one => one.id === id) ? { generation, about: this.abouts.get(id) } : undefined; },
    trusted: id => this.o.devices.all().some(one => one.id === id && one.kind !== "node" && one.firstAt !== undefined),
    inspect: input => this.inspectTarget(input), send: (...args) => this.deliveryCall(...args),
  });
  transferIssueImage(nodeId: string, path: string, log: Log, active: () => boolean) {
    if (!this.abouts.get(nodeId)?.delivery?.issueImages) throw new Refused("请先更新执行机，再派带图片的任务");
    const generation = this.connections.get(nodeId);
    return this.transfer(path, undefined, nodeId, log, () => !!generation && generation === this.connections.get(nodeId) && active());
  }
  readonly changeRemote = this.releases.observe; readonly changePreflight = this.releases.preflight; readonly changeHandover = this.releases.handover;
  readonly effectOptions = this.releases.effects;
  readonly resolveReleaseTarget = this.releases.resolve;
  private tidy(args: Args): Args {
    try { const { node, rest } = this.pick(args); return node ? { ...rest, machine: node.name } : rest; } catch { return args; }
  }
  /** 现在做不了的原因。 */
  private trouble(name: string, args: Args): string | undefined {
    let node: Device | undefined;
    try { ({ node } = this.pick(args)); } catch (error) { return text(error); }
    if (node) return this.online(node.id) ? undefined : `${node.name} 没连着，没做。等它开机连上再说`;
    const lacks = this.o.hands.lacks(name);
    const others = this.all().filter(one => this.has(one.id, name)).map(one => one.name);
    return lacks && `${HERE}${lacks}${others.length ? `。${others.join("、")} 上能做，machine 写它` : ""}`;
  }
  private has(id: string, name: string): boolean { const about = this.abouts.get(id); return !!about && (!["code", "code_look", "look_code"].includes(name) || about.coders.length > 0); }
  private offered(name: string): boolean { return !this.o.hands.lacks(name) || this.all().some(one => this.has(one.id, name)); }
  private readonly params = (base: TObject, which: string, blank = `不写就是${HERE}`): TObject => this.all().length
    ? Type.Object({ ...base.properties, machine: Type.Optional(Type.String({ description: `${which}，写眼前情况里的名字。${blank}` })) }) : base;
  // —— 做一个动作 ——
  private wrap(base: Action): Action {
    const nodes = this, byJob = base.name === "look_code";
    const at = (args: Args) => { try { return this.pick(args); } catch { return { node: undefined, rest: args }; } };
    const on = (args: Args, t = chinese) => args.machine && args.machine !== HERE ? t("在 {0} 上：", args.machine) : "";
    return {
      ...base,
      get params() { return byJob ? base.params : nodes.params(base.params, "在哪台电脑上"); },
      offered: () => this.offered(base.name),
      tidy: args => this.tidy(args),
      refuse: args => this.trouble(base.name, args) ?? base.refuse?.(at(args).rest),
      preview: (args, t) => `${on(args, t)}${base.preview(at(args).rest, t)}`,
      about: base.about && (args => `${on(args)}${base.about!(at(args).rest)}`),
      trace: base.trace && ((args, t) => `${on(args, t)}${base.trace!(at(args).rest, t)}`),
      run: async (args, id, signal, log) => {
        const trouble = this.trouble(base.name, args);
        if (trouble) return { ok: false, text: trouble };
        const { node, rest } = this.pick(args);
        return node ? this.run(node, base, rest, id, signal, log) : base.run(rest, id, signal, log);
      },
      check: async id => {
        const [, node, call] = this.book.acts.findLast(([act]) => act === id) ?? [];
        if (!node) return await base.check?.(id) ?? "unknown";
        return await this.hub.request(node, "core.check", { call }).catch(() => "unknown") as "done" | "not_done" | "unknown";
      },
    };
  }
  private async run(node: Device, action: Action, args: Args, id: string, signal?: AbortSignal, log?: Log): Promise<Receipt> {
    if (!log) throw new Error("没有地方记，就不做");
    if (typeof args.skill === "string") {
      const why = await this.bring(node, args.skill).catch(error => `技能没带到 ${node.name}：${text(error)}`);
      if (why) return { ok: false, text: why };
    }
    const call = crypto.randomUUID();
    if (id) { this.book.acts.push([id, node.id, call]); this.save(); }
    const cancel = () => { void this.hub.request(node.id, "core.cancel", { call }).catch(() => undefined); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const { receipt, logs } = await this.hub.request(node.id, "core.run", { name: action.name, args, id, call, block: this.o.rules().block ?? [] } satisfies RunAsk, 3 * MINUTE) as RunAnswer;
      this.note(node.id, logs, log);
      return receipt.going ? { ...receipt, going: { ...receipt.going, args: { ...receipt.going.args, machine: node.name } } } : receipt;
    } catch (error) {
      // 看的没看成就是没看成；动手的不知道成没成，交给关口去查。
      if (levelOf(action, args) === "look") return { ok: false, text: `${node.name} 没答上来，可能刚断开：${text(error)}` };
      throw new Error(`${node.name} 没回音：${text(error)}`);
    } finally { signal?.removeEventListener("abort", cancel); }
  }
  /** 在那台跑技能的脚本之前，把技能的目录带过去。 */
  private async bring(node: Device, name: string): Promise<string | undefined> {
    const dir = this.o.hands.skills.original(name);
    if (!dir) return `没有“${name}”这个技能`;
    const files = filesIn(dir), hash = createHash("sha256");
    let size = 0;
    for (const file of files) { const at = join(dir, file), bytes = readFileSync(at); size += bytes.length; hash.update(`${file}\0${statSync(at).mode & 0o100}\0${bytes.length}\0`).update(bytes); }
    if (size > SKILL_MOST) return `“${name}”太大了，带不过去（最多 ${SKILL_MOST / 1_000_000} MB）`;
    const stamp = hash.digest("hex");
    if (await this.hub.request(node.id, "core.skill", { name, stamp }, MINUTE)) return undefined;
    const child = Bun.spawn(["tar", "-czf", "-", "-C", dir, "--", ...files.map(file => `./${file}`)], { stdout: "pipe", stderr: "ignore", env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const bytes = Buffer.from(await new Response(child.stdout).arrayBuffer()), call = crypto.randomUUID();
    // 一段一段送，一次送太多会把那条线撑断。
    for (let offset = 0; offset < bytes.length; offset += CHUNK) await this.hub.request(node.id, "core.skill", { name, stamp, call, offset, data: bytes.subarray(offset, offset + CHUNK).toString("base64"), last: offset + CHUNK >= bytes.length }, MINUTE);
    return undefined;
  }
  /** 那边记的，照样记进这边的流水，写明是哪台。 */
  private note(id: string, logs: RunAnswer["logs"], log: Log | undefined): void { for (const [kind, status, detail] of logs) log?.(kind, status, { ...detail, machine: this.nameOf(id) }); }
  private wrapWorker(base: Worker): Worker {
    const nodes = this;
    return {
      ...base,
      get params() { return nodes.params(base.params!, "主人点名要在哪台做才写。点名写成 codex@名字 也一样，接着之前的活不用写", nodes.o.projects?.() ? `project 写名字的，不写这个，照主人定的默认去；还没定的会告诉你，去问主人，别自己挑一台。写目录的，不写就是${HERE}` : undefined); },
      defaultAgent: machine => machine === HERE ? base.defaultAgent?.(machine) : this.aboutOf(machine)?.coders.find(one => !one.problem)?.id,
      offered: () => base.offered?.() !== false && this.offered(base.name),
      tidy: args => { const mine = base.tidy?.(args) ?? args; try { return this.tidy(this.spot(mine)); } catch { return this.tidy(mine); } },
      refuse: args => {
        try { args = this.spot(args); } catch (error) { return text(error); }
        const why = this.trouble(base.name, args);
        return why?.includes("没连着") && base.level === "change" ? `${why}。别自己换一台：直接告诉主人；他想排着等，就建成 issue 挪到排队，它一连上就开始` : why;
      },
      preview: (args, t = chinese) => {
        const { machine, ...rest } = this.tidy(args), usual = rest.continue ? undefined : this.usual(String(machine ?? HERE), rest.project);
        const mine = !rest.agent || rest.agent === usual?.agent ? { ...usual, ...rest } : rest;
        return `${machine ? t("在 {0} 上：", fixed(t, machine)) : ""}${base.preview?.(mine as { task: string }, t) ?? args.task}`;
      },
      start: job => {
        const placed = this.spot(job.args ?? {}), trouble = this.trouble(base.name, placed);
        if (trouble) throw new Refused(trouble);
        const { node, rest } = this.pick(placed), usual = this.usual(node?.name ?? HERE, rest.project);
        const args = usual && !rest.continue ? { ...rest, usual: { agent: usual.agent, model: usual.model, effort: usual.effort, speed: usual.speed } } : rest;
        const task = !job.change && usual?.card && !rest.continue ? `${job.task}\n\n${usual.card}` : job.task;
        if (!node) return base.start({ ...job, task, args });
        if (job.change) throw new Refused("这台节点还不能接经过验收的改动");
        if (args.reviewThread && !this.abouts.get(node.id)?.delivery?.resumeLook) throw new Refused("执行机还不能在原会话里只读补验，请先更新执行机");
        const full = CODE.includes(base.name) ? this.room(node.name) : undefined;
        if (full) throw new Busy(full);
        const project = this.shortOn(node.name, rest.project), other = base.level === "change" && project && [...this.live.values()].find(one => one.node === node.id && one.project === project && this.kinds.get(one.job.id) === base.name);
        if (other) throw new Busy(`${other.job.id} 正在 ${node.name} 的 ${project} 里改，两个一起改会打架。等它做完，或者先叫停`);
        const one = this.follow(job, node.id, `${job.id}/1/${crypto.randomUUID().slice(0, 8)}`);
        one.project = project;
        // 只有 Issue 插件能交来命名函数。普通任务即使夹带了同名参数也不能冒用编号。
        if (base.name === "code") {
          if (typeof args.issueTitle !== "function") delete args.issueId;
          delete args.issueTitle;
          delete args.issueImages; // 只用下面从中枢传过去的副本，不收调用者写的路径
        }
        this.send(one, { ref: one.ref, call: crypto.randomUUID(), id: job.id, kind: base.name, task, args, block: this.o.rules().block ?? [], most: this.o.most?.(node.name) });
        return this.running(one);
      },
      resume: job => {
        const known = this.book.jobs[job.id];
        if (!known) return base.resume?.(job);
        if (known.uploading) return undefined;
        if (!this.o.devices.all().some(one => one.id === known.node)) return undefined;
        job.progress(`等 ${this.nameOf(known.node)} 连回来`);
        return this.running(this.follow(job, known.node, known.ref, base.name));
      },
    };
  }
  /** 写的是项目名，就换成哪台的哪个目录；接着之前的活，原来在哪就在哪。 */
  private spot(args: Args): Args {
    const book = this.o.projects?.(), project = String(args.project ?? "").trim();
    if (!project || /^[~/]/.test(project)) return args;
    if (args.continue) { const { project: _project, ...rest } = args; return rest; }
    if (!book) throw new Refused("项目要写目录，从 ~ 或 / 开头");
    const [agent, where] = String(args.agent ?? "").replace(/^@/, "").split("@");
    return { ...args, ...(where ? { agent } : {}), ...book.place(project, String(args.machine ?? where ?? "").trim() || undefined) };
  }
  private shortOn(name: string, project: unknown): string | undefined { const home = this.homeOf(name); return typeof project === "string" ? home ? shorten(project.replace(/(.)\/+$/, "$1"), home) : project : undefined; }
  private usual(name: string, project: unknown): ReturnType<Projects["how"]> { const path = this.shortOn(name, project); return path === undefined ? undefined : this.o.projects?.()?.how(name, path); }
  private readonly kinds = new Map<string, string>();
  private follow(job: Job, node: string, ref: string, kind?: string): Live {
    if (kind) this.kinds.set(job.id, kind);
    const one: Live = { job, node, ref, off: () => undefined };
    this.listen(one, ref, !kind && typeof job.args?.issueImages === "function");
    return one;
  }
  private listen(one: Live, ref: string, uploading = false): void {
    one.off(); this.live.delete(one.ref);
    one.ref = ref;
    this.live.set(ref, one);
    this.book.jobs[one.job.id] = { node: one.node, ref, ...(uploading ? { uploading } : {}) };
    this.save();
    let askedTitle = false;
    one.off = this.hub.subscribeRun(ref, event => {
      const news = event as JobNews;
      if (this.closed) return;
      if (news.type === "progress") one.job.progress(news.text);
      else if (news.type === "note") one.job.note?.(news.text);
      else if (news.type === "log") this.note(one.node, [news.log], one.job.log);
      else if (news.type === "used") this.o.used({ ...news.used, source: "code", job: one.job.id, machine: this.nameOf(one.node) });
      else if (news.type === "title" && !askedTitle && typeof one.job.args?.issueTitle === "function") {
        // 远端只报本次运行的 ref。模型和 Issue 原文都取中枢自己的，重发不重复问。
        askedTitle = true;
        const make = one.job.args.issueTitle;
        void Promise.resolve().then(() => make(AbortSignal.timeout(20_000))).catch(() => null)
          .then(title => this.hub.request(one.node, "core.title", { ref, title })).catch(() => undefined);
      }
      else if (news.type === "finish") { this.over(one); one.job.finish(news.ok, news.text, news.failure); }
    });
  }
  private over(one: Live): void { one.off(); clearTimeout(one.told); this.live.delete(one.ref); }
  private send(one: Live, ask: JobAsk): void {
    this.kinds.set(one.job.id, ask.kind);
    one.ask = ask;
    const alive = () => !this.closed && this.live.get(ask.ref) === one;
    let sent = false;
    const deliver = async () => {
      const source = one.job.args?.issueImages;
      if (!ask.again && ask.kind === "code" && ask.args?.issueId && typeof source === "function") {
        const paths: string[] = [];
        for (const path of source()) {
          if (!one.job.log) throw new Error("没有地方记，不能传图片");
          paths.push(await this.transfer(path, undefined, one.node, one.job.log, alive));
        }
        ask.args.issueImages = paths;
        ask.task = withIssueImages(ask.task, paths);
      }
      // 传图期间可能叫停或断线重连，旧的一趟不能再派。
      if (!alive()) return;
      const known = this.book.jobs[one.job.id];
      if (known?.uploading) { delete known.uploading; this.save(); }
      sent = true;
      await this.hub.request(one.node, "core.job", ask, MINUTE);
    };
    void deliver().catch((error: unknown) => {
      // 已派出的活断线后等它连回来对一遍；传图没成功的根本没开工。
      if (!alive() || (sent && !this.online(one.node))) return;
      this.over(one);
      one.job.finish(false, sent ? text(error) : `Issue 图片没传到，未开工：${text(error)}`);
    });
  }
  /** 那台重启过，或者根本没收到：让它照底账接着干。 */
  private again(one: Live): void {
    const turn = Number(one.ref.split("/")[1]) + 1;
    this.listen(one, `${one.job.id}/${turn}/${crypto.randomUUID().slice(0, 8)}`);
    one.job.progress(`${this.nameOf(one.node)} 重启过，让它接着干`);
    this.send(one, { id: one.job.id, kind: this.kinds.get(one.job.id) ?? "code", task: one.job.task, ...one.ask, ref: one.ref, again: true, block: this.o.rules().block ?? [], most: this.o.most?.(this.nameOf(one.node)) });
  }
  private running(one: Live): ReturnType<Worker["start"]> {
    return { stop: async () => {
      this.over(one);
      if (!this.online(one.node)) return `${this.nameOf(one.node)} 没连着，那边可能还在跑，连回来马上停`;
      return await this.hub.request(one.node, "core.stop", { ref: one.ref }).catch(() => `${this.nameOf(one.node)} 没回音，不知道停了没有，连回来再停一次`) as number | string;
    } };
  }
  // —— 给玄武用的 ——
  packages(): Package[] {
    const wrapped = this.o.hands.packages.map(pack => ({
      ...pack, actions: pack.actions.map(action => this.wrap(action)), ...(pack.workers ? { workers: pack.workers.map(worker => this.wrapWorker(worker)) } : {}),
      ...(pack.now ? { now: () => { const { label, rows } = pack.now!(); return { label, rows: [...rows, ...this.all().flatMap(one => (this.online(one.id) ? this.abouts.get(one.id)?.sessions ?? [] : []).map(row => `${row}｜在 ${one.name} 上`))] }; } } : {}),
    }));
    return [...wrapped, { id: "nodes", actions: [this.carry()], now: () => ({ label: "能动手的电脑（工具里的 machine 写名字）", rows: this.all().length ? [this.line(HERE, this.o.hands.about(), "，玄武自己在这台"), ...this.all().map(one => this.line(one.name, this.online(one.id) ? this.abouts.get(one.id) : undefined))] : [] }) }];
  }
  private line(name: string, about?: About, more = ""): string {
    if (!about) return `${name}｜没连着`;
    const coders = about.coders.map(one => `${one.id}${one.problem ? "（现在用不了）" : ""}`).join("、");
    return `${name}${more}｜${about.os === "darwin" ? "Mac" : about.os}｜主目录 ${about.home}｜你在那里的目录 ${about.work}｜${about.shell ? "有隔离环境" : "没有隔离环境"}｜代码 AI：${coders || "没有"}`;
  }
  private aboutOf(name: string): About | undefined { if (name === HERE) return this.o.hands.about(); const one = this.all().find(device => device.name === name); return one && this.abouts.get(one.id); }
  homeOf(name: string): string | undefined { return name === HERE ? this.o.hands.home : this.aboutOf(name)?.home; }
  /** 主人自己的 AI 正在那台的那个项目里干活。没连着的不知道，当没有。 */
  own(name: string, project: string): Working | undefined {
    const about = this.aboutOf(name);
    return about?.working?.find(one => inside(project.replace(/^~/, about.home), one.cwd));
  }
  /** 输入框里能 @ 的。别的电脑上的写成 codex@名字。 */
  agents(): Array<{ id: string; name: string; problem: string | null }> {
    return [...this.o.hands.about().coders, ...this.all().flatMap(one => (this.abouts.get(one.id)?.coders ?? []).map(({ id, name, problem }) => ({ id: `${id}@${one.name}`, name: `${name}（${one.name}）`, problem: this.online(one.id) ? problem : `${one.name} 没连着` })))];
  }
  private async transfer(path: string, from: string | undefined, to: string | undefined, log: Log, active: () => boolean): Promise<string> {
    const call = crypto.randomUUID();
    for (let offset = 0; ;) {
      if (!active()) throw new Refused("被叫停了，没拿完");
      const got = (from ? await this.hub.request(from, "core.take", { path, offset, block: this.o.rules().block ?? [] }, MINUTE) : this.o.hands.take(path, offset, log)) as { name: string; size: number; data: string; logs?: RunAnswer["logs"]; problem?: string };
      if (from) this.note(from, got.logs ?? [], log);
      if (got.problem) throw new Refused(got.problem);
      const next = offset + Buffer.byteLength(got.data, "base64"), part = { call, name: got.name, offset, data: got.data, last: next >= got.size };
      if (!part.last && next === offset) throw new Refused("文件拿到一半变短了，没拿成");
      const put = to ? await this.hub.request(to, "core.put", part, MINUTE) as string : this.o.hands.put(part);
      if (part.last) return put;
      offset = next;
    }
  }
  private carry(): Action<{ path: string; from: string; to: string }> {
    const Where = (description: string) => Type.String({ description: `${description}，写眼前情况里电脑的名字，玄武自己这台写 ${HERE}` });
    const trouble = ({ from, to }: { from: string; to: string }) => from === to ? "两边是同一台" : this.trouble("carry_file", { machine: from }) ?? this.trouble("carry_file", { machine: to });
    return {
      name: "carry_file", level: "look", offered: () => this.all().length > 0,
      description: "把一台电脑上的一个文件拿一份到另一台，放进你在那台的目录，原件不动。要放到主人那台的别处，拿过去以后再用 move_files。",
      params: Type.Object({ path: Type.String({ description: "哪个文件" }), from: Where("在哪台"), to: Where("拿到哪台") }),
      preview: (args, t = chinese) => t("从 {0} 拿 {1} 到 {2}", fixed(t, args.from), args.path, fixed(t, args.to)), trace: (args, t = chinese) => t("从 {0} 拿了 {1} 到 {2}", fixed(t, args.from), args.path, fixed(t, args.to)), refuse: trouble,
      run: async (args, _id, signal, log) => {
        const why = trouble(args);
        if (why) return { ok: false, text: why };
        if (!log) throw new Error("没有地方记，就不拿");
        const [from, to] = [this.pick({ machine: args.from }).node, this.pick({ machine: args.to }).node];
        try {
          const put = await this.transfer(args.path, from?.id, to?.id, log, () => !signal?.aborted);
          return { ok: true, text: `拿到了，在 ${args.to} 的 ${put}` };
        } catch (error) { return { ok: false, text: `没拿成：${text(error)}` }; }
      },
    };
  }
}
