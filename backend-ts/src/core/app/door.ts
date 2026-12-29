import { deviceLocale } from "../words.ts";
import { ownerError } from "../ownerError.ts";
import type { AppAgentList } from "../../app/appAgentsContract.ts";
import { appMeta, type AppFeedPage, type AppStreamEvent, checkAppContract } from "../../app/appContract.ts";
import { NODE_AGENT_PATH_PREFIX } from "../../nodes/protocol.ts";
import { type Attached, filesOf, MAX_FILE } from "../attachments.ts";
import { MINUTE } from "../clock.ts";
import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Ask } from "../web/asks.ts";
import { eventStream } from "../sse.ts";
import { readSubjects, subjectGET, writeSubject } from "../subjectRoutes.ts";
import { parseRef, Refused } from "../turn.ts";
import { type Device, type Devices, lanAddress } from "./devices.ts";
import type { Nodes } from "../packages/node/nodes.ts";
import { desktopApproval } from "./desktopApproval.ts";
import { feedOf } from "./feed.ts";
import { fromOutside, OUTSIDE } from "./outside.ts";
import type { openVoice } from "./voice.ts";
import type { Sender } from "./push.ts";

export interface DoorOptions {
  core: Core; devices: Devices; port: number;
  /** 干活的电脑也从这个门进来，走自己的三个地址。 */
  nodes?: Nodes;
  /** 玄武的钟比真钟快多少。 */
  skew(): number; /** 网页上等着点的。 */ asks?(): Ask[];
  /** 主人在这个入口动过手。 */
  used(name: string): void;
  seen(ref: string, name: string, deviceId: string, version?: string): void;
  /** 按钮，直接绑定那一件，不经过模型。 */
  press: { card(ref: string, ok: boolean, from: string): void; cancel(ref: string, from: string): void; stop(ref: string): Promise<string> };
  changed(): void;
  /** 输入框里能 @ 谁。 */
  agents(): AppAgentList;
  /** 送锁屏提醒的。没给就是没开。 */
  sender?: Sender;
  voice?: ReturnType<typeof openVoice>;
  autoSpeak?: { read(): boolean; save(value: boolean): void };
}
const TEXT_MAX = 4000;
/** 手机 20 秒没动静就当断了，心跳要比它密。 */
const BEAT = 8_000;
/** 开着的 App 每 30 秒报一次。这么久没报，连接还在也不算在眼前，例如手机没电了。 */
const LEASE = 90_000;
/** 除了传文件，一次请求最多这么大。 */
const BODY_MAX = 64 * 1024;

/**
 * 手机和桌宠进来的门，开在局域网上。只认配过对的设备，一台一个凭据；一台都没有就不开。
 * 走现成 App 的接口，只有对话、卡片、活和倒计时。管设备、管文件、管授权这些只能在本机网页上做。
 */
export class Door {
  private refusal(status: number, text: string) { return Response.json({ message: ownerError(this.o.core.language, text) }, { status }); }
  private server?: Bun.Server<undefined>;
  private readonly links = new Map<string, Set<{ push(): void; close(): void }>>();
  /** 每台最近一次确定开在眼前是什么时候。 */
  private readonly alive = new Map<string, number>();
  private readonly watchers = new Set<() => void>();
  private readonly told = new Map<string, number>();
  /** 开不了门的原因，例如口被占了。 */
  problem = "";

  constructor(private readonly o: DoorOptions) {}

  get url(): string | undefined {
    const ip = this.server && lanAddress();
    return ip && this.server && `http://${ip}:${this.server.port}`;
  }

  pair(name: string, kind: Device["kind"]): string {
    const ip = lanAddress();
    if (!ip) throw new Refused("找不到可用的局域网地址。让两台设备连上同一个局域网，再重新配对。有多张网卡时，启动中枢前把 XUANWU_LAN_IP 设成中枢这台电脑的局域网 IPv4 地址，例如 192.168.1.20。");
    const { device, token } = this.o.devices.add(name, kind);
    this.refresh();
    if (!this.server) {
      const problem = this.problem;
      this.o.devices.remove(device.id);
      this.refresh();
      throw new Refused(problem || "门没开起来");
    }
    return `xuanwu://pair?hub=http://${ip}:${this.server.port}&token=${token}`;
  }

  online(device: Device): boolean { return device.kind === "node" ? !!this.o.nodes?.online(device.id) : !!this.links.get(device.id)?.size; }

  /** 开在主人眼前。手机到了后台会自己说，断得不干净的靠租约。 */
  watching(device: Device): boolean { return this.online(device) && Date.now() - (this.alive.get(device.id) ?? 0) < LEASE; }

  /** 有设备就开着，没有就关上。撤掉的马上断。 */
  refresh(): void {
    this.o.nodes?.refresh();
    const good = new Set(this.o.devices.all().map(device => device.id));
    for (const [id, links] of this.links) if (!good.has(id)) for (const link of [...links]) link.close();
    if (!good.size) { void this.server?.stop(true); this.server = undefined; this.problem = ""; return; }
    if (this.server) return;
    try {
      this.server = Bun.serve({ hostname: "0.0.0.0", port: this.o.port, development: false, maxRequestBodySize: MAX_FILE + 64 * 1024, fetch: (request, server) => { server.timeout(request, 0); return this.answer(request); } });
      this.problem = "";
    } catch (error) { this.problem = `手机和桌宠连不进来：${error instanceof Error ? error.message : error}`; }
  }

  /** 有变化了，给开着的都推一遍。 */
  push(): void {
    for (const links of this.links.values()) for (const link of [...links]) link.push();
    for (const watcher of [...this.watchers]) watcher();
  }
  close(): void { void this.server?.stop(true); this.server = undefined; }

  private async answer(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    // 手机和桌宠都不是网页，带着来源的一定是别的网站借浏览器发来的。
    if (request.headers.has("origin")) return this.refusal(403, "不收网页发来的请求");
    const side = this.o.devices.side(request);
    if (side && path.startsWith(OUTSIDE)) return fromOutside(this.o.core, request, path, side.name);
    const device = this.o.devices.owner(request);
    if (!device) {
      this.refused(request.headers.has("authorization") ? "凭据不对" : "没有凭据");
      return this.refusal(401, "这台设备没配过对，或者已经撤掉了");
    }
    const node = path.startsWith(NODE_AGENT_PATH_PREFIX) ? this.o.nodes : undefined;
    // 两种凭据各走各的：干活的电脑说的话，不能当成主人说的。
    if (node ? device.kind !== "node" : device.kind === "node" || !path.startsWith("/api/app/")) return this.refusal(404, "没有这个地址");
    try { return node ? await node.answer(request, path, device) : await this.route(request, path.slice("/api/app/".length), device); }
    catch (error) {
      if (error instanceof Refused) return this.refusal(409, error.message);
      if (error instanceof SyntaxError || error instanceof URIError) return this.refusal(400, "内容没写对");
      console.error("[core] 设备请求出错", error);
      return this.refusal(500, "出错了，看一下玄武那边的日志");
    }
  }

  private async route(request: Request, path: string, device: Device): Promise<Response> {
    const owner = { actor: `device:${device.id}`, device: { id: device.id, name: device.name }, current: () => this.o.devices.owner(request)?.id === device.id };
    const approval = device.kind === "pet" && /^cards\/([AGW][1-9]\d{0,15})\/approval$/.exec(path);
    if (request.method === "GET") {
      if (approval) return Response.json(desktopApproval(this.o.core, approval[1], this.o.asks?.() ?? [], this.o.skew(), device.id),
        { headers: { "cache-control": "no-store" } });
      if (subjectGET(path)) return await readSubjects(this.o.core, path, new URL(request.url), owner, request.signal);
      if (path === "voice/status") return this.o.voice?.status(this.o.autoSpeak?.read()) ?? this.refusal(404, "还没设置手机语音");
      if (path === "meta") return Response.json(appMeta(new Date(), this.o.core.t("玄武"), deviceLocale(this.o.core.language)));
      if (path === "feed") return Response.json(this.feed(device.id));
      if (path === "agents") return Response.json(this.o.agents() satisfies AppAgentList);
      if (path === "push-health") return Response.json(this.o.sender?.health ?? { status: "not_configured", last_failure_at: null, next_attempt_at: null });
      const file = /^uploads\/([^/]+)\/content$/.exec(path);
      if (file) return this.o.core.attachments.response(decodeURIComponent(file[1])) ?? this.refusal(404, "没有这个附件");
      if (path === "events") return this.events(request.signal, device);
      const got = await this.plugged(path, device);
      if (got) return got;
      return this.refusal(404, "新的玄武还没有这一项");
    }
    if (request.method !== "POST") return this.refusal(404, "没有这个地址");
    if (path === "voice/transcribe") return this.o.voice?.transcribe(request, () => !!this.o.devices.owner(request)) ?? this.refusal(503, "还没设置语音识别");
    if (path === "uploads") {
      const file = await request.formData().then(form => form.get("file"), () => undefined);
      if (!(file instanceof File)) return this.refusal(400, "没有收到文件");
      try { return Response.json(await this.o.core.attachments.add(file), { status: 201 }); } catch (error) { if (error instanceof Refused) return this.refusal(400, error.message); throw error; }
    }
    if (!(Number(request.headers.get("content-length") ?? Infinity) <= BODY_MAX)) return this.refusal(413, "太长了");
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return this.refusal(400, "内容没写对");
    if (!this.o.devices.owner(request)) return this.refusal(401, "这台设备已经撤掉了");
    if (approval) {
      // 与普通设备的 decision 入口分开，老中枢不能忽略新版本字段后误放行。
      const ref = approval[1], input = body as Record<string, unknown>;
      const { version, card } = desktopApproval(this.o.core, ref, this.o.asks?.() ?? [], this.o.skew(), device.id);
      if (input.decision !== "approve" || input.version !== version || input.expected_updated_at !== card.updated_at)
        throw new Refused("这条待办已经变了，请重新查看。");
      this.o.used(device.name);
      await this.pressCard(ref, true, device, card.intent);
      return Response.json({ ok: true });
    }
    if (path === "subject") {
      if (!request.headers.get("content-type")?.startsWith("application/json")) return this.refusal(415, "只收 JSON");
      return await writeSubject(this.o.core, body, owner, request.signal);
    }
    if (path === "voice/preferences") {
      const value = (body as { auto_speak?: unknown }).auto_speak;
      if (typeof value !== "boolean") return this.refusal(400, "自动朗读只能选开或关");
      if (!this.o.autoSpeak) return this.refusal(503, "这里不能保存朗读设置");
      this.o.autoSpeak.save(value);
      return Response.json({ ok: true, auto_speak: value }, { headers: { "cache-control": "no-store" } });
    }
    if (path === "voice/speak") return this.o.voice?.speak(body as Record<string, unknown>, request.signal) ?? this.refusal(503, "还没设置朗读");
    if (path === "messages") return this.say(request, body as Record<string, unknown>, device);
    if (path === "presence") {
      if ((body as { online?: unknown }).online === true) this.alive.set(device.id, Date.now()); else this.alive.delete(device.id);
      return Response.json({ ok: true });
    }
    if (path === "push-token") {
      if (checkAppContract("app.push_token.v1", body).length) return this.refusal(400, "推送地址没写对");
      const { token } = body as { token: string | null };
      // 登记之前的事不补提。
      if (token !== (device.push?.token ?? null)) this.o.devices.setPush(device.id, token ? { token, at: this.o.core.clock.now(), told: [] } : undefined);
      return Response.json({ ok: true });
    }
    if (path === "push-test") {
      const { sender } = this.o;
      return Response.json({ result: !sender ? "NOT_CONFIGURED" : !device.push ? "UNREGISTERED" : await sender.send(device.push.token, "push-test", 1, "push-test", this.o.core.t("这是一条测试通知")) });
    }
    const card = /^cards\/([^/]+)\/(decision|shown)$/.exec(path);
    if (!card) return await this.plugged(path, device, body as Record<string, unknown>) ?? this.refusal(404, "新的玄武还没有这一项");
    const ref = decodeURIComponent(card[1]);
    if (card[2] === "shown") {
      if (checkAppContract("app.card_shown.v1", body).length) return this.refusal(400, "卡片版本没写对");
      this.o.seen(ref, device.name, device.id, (body as { expected_updated_at?: string }).expected_updated_at);
      this.o.core.tick();
      return Response.json({ ok: true, server_time: new Date().toISOString() });
    }
    await this.decide(ref, body as Record<string, unknown>, device);
    return Response.json({ ok: true });
  }

  /** 插件自己的几页。 */
  private async plugged(path: string, device: Device, body?: Record<string, unknown>): Promise<Response | undefined> {
    for (const { phone } of this.o.core.packages) {
      const got = await phone?.ask(path, body, { id: device.id, name: device.name });
      if (!got) continue;
      if (body) this.o.used(device.name);
      if (got.did) this.o.core.journal.add("did", { text: `${got.did}，在${device.name}上` });
      return Response.json(got.value);
    }
    return undefined;
  }

  private async decide(ref: string, body: Record<string, unknown>, device: Device): Promise<void> {
    const item = this.feed(device.id).items.find(one => one.type === "card" && one.card.id === ref);
    // 点的必须是现在这张，不是手机上还没刷新的旧的。
    if (item?.type !== "card" || item.card.updated_at !== body.expected_updated_at) throw new Refused("这张卡已经不在了");
    const ok = body.decision === "approve";
    if (!ok && body.decision !== "reject") throw new Refused("这张卡没有这个选项");
    this.o.used(device.name);
    const core = this.o.core;
    if (item.card.intent === "subject_question") {
      const match = /^subject-question:T([1-9]\d*):([a-f0-9]{64})$/.exec(ref), choiceId = body.choice_id;
      if (!ok || !match || typeof choiceId !== "string" || !item.card.choices?.some(one => one.id === choiceId)) throw new Refused("请选择一个答案");
      core.todos.answer(`todo:${match[1]}:question`, match[2], { choiceId }, device.name);
      return;
    }
    if (item.card.intent === "delivery_ready") {
      const match = /^delivery-ready:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(ref);
      const choice = body.choice_id, picked = typeof choice === "string" && /^(push|deploy)(?::(G[1-9]\d{0,15}))?$/.exec(choice);
      if (!ok || !match || !picked || !item.card.choices?.some(one => one.id === choice) || !core.effects) throw new Refused("请选择这次要准备的操作");
      const current = core.effects.available(match[1], device.id);
      if (!current || core.snoozes.options(ref)?.decision.version !== match[2]) throw new Refused("这次交付准备卡已经变了");
      await core.effects.plan(match[1], current.source.version, picked[1] as "push" | "deploy", { id: device.id, name: device.name }, picked[2]);
      this.o.changed();
      return;
    }
    if (item.card.intent === "delivery_next") {
      const match = /^delivery-next:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(ref);
      const options = item.card.choices ?? [], kind = body.choice_id ?? (options.length === 1 ? options[0].id : undefined);
      if (!ok || !match || !core.effects || (kind !== "push" && kind !== "deploy") || !options.some(one => one.id === kind)) throw new Refused("请选择要重新核对的交付操作");
      await core.effects.plan(match[1], match[2], kind, { id: device.id, name: device.name });
      this.o.changed();
      return;
    }
    if (item.card.intent === "watch_pick") {
      const match = /^watch-pick:T([1-9]\d*):([a-f0-9]{64})$/.exec(ref), sha = body.choice_id;
      if (!ok || !match || typeof sha !== "string" || !item.card.choices?.some(one => one.id === sha) || !core.sessionTasks) throw new Refused("请选择这一张卡里的提交");
      const subjectKey = `todo:${match[1]}`, current = core.sessionTasks.read(subjectKey);
      if (!current || core.snoozes.options(ref)?.decision.version !== match[2]) throw new Refused("这次选版已经变了");
      const found = await core.sessionTasks.preparePick({ op: "pickWatchCommit", subjectKey, version: current.version, sha, requestId: ref });
      if (core.snoozes.options(ref)?.decision.version !== match[2]) throw new Refused("这次选版已经变了");
      if (!this.o.devices.all().some(one => one.id === device.id && one.firstAt !== undefined)) throw new Refused("这台设备已经撤掉了");
      core.sessionTasks.select(found);
      core.tick();
      return;
    }
    if (item.card.intent === "followup" && ok && item.card.primary) {
      const id = parseRef(ref), key = `todo:${id?.id}`, view = id?.kind === "T" ? core.watches.read(key) : undefined;
      if (!view) throw new Refused("这件跟进已经不在了");
      core.watches.check(core.watches.canCheck(key, view.version));
      return;
    }
    const owner = this.o.core.packages.find(pack => pack.phone?.cards(() => "").some(card => card.id === ref));
    if (owner) { this.o.core.journal.add("did", { text: `${await owner.phone!.press(item.card, body)}，在${device.name}上` }); this.o.changed(); return; }
    await this.pressCard(ref, ok, device, item.card.intent);
  }

  private async pressCard(ref: string, ok: boolean, device: Device, intent?: string): Promise<void> {
    const id = parseRef(ref);
    const gated = id?.kind === "A" || id?.kind === "G" ? this.o.core.gate.row(id.id) : undefined;
    if (id && gated && this.o.core.actions.get(gated.action)?.deviceApproval) {
      if (!(ok ? this.o.core.gate.approve(id.id, device.id) : this.o.core.gate.decline(id.id))) throw new Refused("这张交付批准已经失效");
      this.o.core.journal.add("did", { text: `主人在${device.name}上处理了交付批准 ${ref}` });
      return;
    }
    if (intent === "confirm") return this.o.press.card(ref, ok, device.name);
    if (ok) throw new Refused("这一件不用点同意");
    if (intent === "countdown") return this.o.press.cancel(ref, device.name);
    await this.o.press.stop(ref);
  }

  private say(request: Request, body: Record<string, unknown>, device: Device): Response {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const { core } = this.o, given = request.headers.get("idempotency-key");
    if (given !== null && !/^[\w-]{1,100}$/.test(given)) return this.refusal(400, "这句话的编号不对");
    // 没等到回音又发来的，编号一样，只记一句，照样答原来那一句。放在请求头里，老玄武不认也不会拒收。
    const key = `app:${device.id}:${given ?? crypto.randomUUID()}`;
    const mailOf = () => core.store.get<Mail>("select * from inbox where key=?", key);
    const card = body.card_ref as { id?: unknown; updated_at?: unknown } | undefined;
    const cardId = typeof card?.id === "string" ? card.id : "";
    const question = /^subject-question:T([1-9]\d*):([a-f0-9]{64})$/.exec(cardId);
    const old = mailOf();
    if (old) {
      // 原件可能已不在了。重试只核对当时收下的附件编号，不能再交一份给模型。
      const ids = body.attachments ?? [];
      if (old.body !== text || old.todo !== (question ? Number(question[1]) : null) || !Array.isArray(ids)
        || JSON.stringify([...new Set(ids)]) !== JSON.stringify(filesOf(old).map(file => file.id))) {
        return this.refusal(409, "这句的编号已经用过");
      }
    } else {
      let files: Attached[];
      try { files = core.attachments.pick(body.attachments); } catch (error) { if (error instanceof Refused) return this.refusal(400, error.message); throw error; }
      if ((!text && !files.length) || text.length > TEXT_MAX) return this.refusal(400, "一句话最多 4000 字，也不能是空的");
      if (question) {
        if (!text || files.length) return this.refusal(400, "这张问题卡只收文字答复");
        core.todos.answer(`todo:${question[1]}:question`, question[2], { text }, device.name, undefined, key);
      } else {
        const ref = parseRef(cardId);
        const about = ref?.kind === "A" ? core.gate.row(ref.id) : undefined;
        core.ownerSays(text, device.name, key, about && `主人指着 A${about.id} 说的：${core.gate.preview(about)}`, files, undefined, device.id);
      }
    }
    this.o.used(device.name);
    const mail = old ?? mailOf()!;
    const id = core.store.get("select id from conversation where how='owner' and at=? and channel=? and text=? and files=?", mail.received_at, mail.channel, mail.body, mail.files)?.id;
    const accepted = { ok: true, turn_id: `c${id}`, at: new Date(mail.received_at - this.o.skew()).toISOString() };
    if (!request.headers.get("accept")?.includes("text/event-stream")) return Response.json(accepted);
    // 收下就先答一声，手机上显示“正在想”；答完、作废或等太久再收尾。回话本身从事件流走。
    return eventStream(request.signal, BEAT, (send, close) => {
      const event = (type: string, data: object = {}) => send(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event("accepted", accepted);
      const until = Date.now() + 10 * MINUTE;
      const check = () => { if (core.dead || Date.now() > until || core.store.get("select 1 from inbox where id=? and state='done'", mail.id)) { event("completed"); close(); } };
      this.watchers.add(check);
      check();
      return () => { this.watchers.delete(check); };
    });
  }

  private feed(deviceId?: string): AppFeedPage { return feedOf(this.o.core, this.o.skew(), this.o.asks?.(), deviceId); }

  private events(signal: AbortSignal, device: Device): Response {
    return eventStream(signal, BEAT, (send, close) => {
      const event = (data: AppStreamEvent) => send(`data: ${JSON.stringify(data)}\n\n`);
      let sent = new Map<string, string>();
      let status = "";
      const push = (first = false) => {
        const page = this.feed(device.id);
        // App 收到第一条就去取一遍全的，所以先发状态。
        if (JSON.stringify(page.status) !== status) { status = JSON.stringify(page.status); event({ type: "status", status: page.status }); }
        const next = new Map(page.items.map(item => [item.id, JSON.stringify(item)]));
        if (!first) {
          for (const id of sent.keys()) if (!next.has(id)) event({ type: "feed.remove", id });
          for (const item of page.items) if (sent.get(item.id) !== next.get(item.id)) event({ type: "feed.upsert", item });
        }
        sent = next;
      };
      this.alive.set(device.id, Date.now());
      const link = { push: () => push(), close };
      this.links.set(device.id, (this.links.get(device.id) ?? new Set()).add(link));
      push(true);
      this.o.changed();
      return () => { this.links.get(device.id)?.delete(link); this.o.changed(); };
    });
  }

  /** 有人拿着不对的凭据来敲门，记下来。一分钟同样的只记一次。 */
  private refused(why: string): void {
    const now = Date.now();
    if (now - (this.told.get(why) ?? 0) < MINUTE) return;
    this.told.set(why, now);
    this.o.core.journal.add("door", { status: "refused", text: `有人从手机和桌宠的门进来，${why}，没让进` });
    this.o.changed();
  }
}
