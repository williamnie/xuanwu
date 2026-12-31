import { mergeSession, registerSessions, reviewSession, sessionKey, visibility, type SessionIndex } from "../../perception/sessions/bridge.ts";
import { directChats, type Locations } from "./direct.ts";
import { sessionPreviews } from "./preview.ts";
import { deliverFiles } from "./reply.ts";
import { settingsProblem, type ReplyExtras, type ReplySettings } from "../../../app/sessionReplySettings.ts";
import type { Attachments } from "../../attachments.ts";
import { chinese, fixed } from "../../words.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replyTail, silentHeartbeat } from "./attentionText.ts";
import { summarizeAgentReply } from "../../../app/agentSessionSummary.ts";
import { sessionAttention, type AttentionCache, type Reply } from "./attention.ts";
import type { AttentionJudge } from "./attentionModel.ts";
import type { AppCard } from "../../../app/appContract.ts";
import type { AppAgentSessionList, AppSessionMessage } from "../../../app/appSessionContract.ts";
import type { SessionUpload, WorkspaceSession } from "../../../app/sessionPresentation.ts";
import { type ContinuationCapability, type ExternalAgent, type ContinuationUpdate, isContinuationUpdate } from "../../../app/sessionContinuationTypes.ts";
import type { ApprovalPrompt } from "../../../providers/core/approvalPrompt.ts";
import { redactSensitiveText } from "../../../util/redact.ts";
import { DAY, MINUTE } from "../../clock.ts";
import type { Host, Package } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { type Answer, type Ask, type Exchange, type Heard, isCommitEvidence, isCreatedFileEvidence } from "./ear.ts";

/** 一台连着的电脑，问得到它上面的会话。 */
export interface Site { transfer?(path: string, active: () => boolean): Promise<string>; name: string; id?: string; ask(ask: Ask, ms?: number): Promise<Answer>; commitEvidence?: true; createdFileEvidence?: true }
/** 主人从手机、桌宠送进会话的一句。 */
interface Note { extras?: ReplyExtras; prompt?: string; images?: string[]; display?: string; id: string; client: string; key: string; site: string; deviceId?: string; actor?: string; version?: string; heard: Heard; text: string; status: ContinuationUpdate["status"]; reason?: string; said?: string; approval?: ApprovalPrompt; /** 点过的那条授权。 */ answered?: string; /** 已经交给那台电脑，再也不重发。 */ handed: boolean; at: number; changed: number }
interface Book {
  /** 插件接上、首次启用帮手的起点，之前停着的不补提或补判。 */
  since: number; attentionSince?: number; attention?: AttentionCache;
  /** 每个会话看到哪一刻了。 */
  seen: Record<string, number>; notes: Note[]; index?: Record<string, SessionIndex>;
}
interface Options extends Locations { attachments?(): Attachments; dir: string; now(): number; judge?: AttentionJudge; attentionTimeoutMs?: number; /** 多久问一遍各台电脑，毫秒。 */ pace?: number; /** 第几次没成，隔多久再试。 */ wait?(tries: number): number }

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
const QUIET = 2 * MINUTE, PATIENT = 10 * MINUTE;
const over = (note: Note) => note.status === "completed" || note.status === "failed";
const words = (error: unknown) => error instanceof Error ? error.message : String(error);
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const keyOf = (one: Heard) => `${one.agent}:${one.id}`;
// 本轮要求仅供分拣，不要在主人下次回话时把上一轮问题也写进回执。
const forNote = ({ request, history: _history, ...heard }: Heard) => ({
  ...heard, title: request && request.startsWith(heard.title) ? heard.project : heard.title,
});
const RESUME: Record<string, string> = { claude: "claude --resume", codex: "codex resume", antigravity: "agy --resume" };
const resume = (one: Heard) => `${RESUME[one.agent]} ${one.id}`;

function checkSettings(agent: string, settings: ReplySettings, can: ContinuationCapability) {
  const model = settings.model ?? can.directSettings?.model ?? (can.directSettings && can.models?.find(row => row.isDefault)?.id);
  return settingsProblem(agent, { ...settings, model }, can.models);
}

/** 拔掉时忘掉“从什么时候算起”，下次接上从那时起算。 */
export function forget(dir: string): void {
  const file = join(dir, "book.json");
  if (existsSync(file)) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")) as Book, since: undefined }), { mode: 0o600 });
}

/**
 * 主人回的话原样送进会话。帮手只判断这一轮是否需要主人处理，不能插话或替主人批准。
 * 设计见 docs/architecture/xuanwu/remote-control.md。
 */
export function remotePackage(o: Options): Package {
  const file = join(o.dir, "book.json"), wait = o.wait ?? (tries => Math.min(3000 * 2 ** tries, 15_000));
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const book: Book = { seen: {}, notes: [], ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Partial<Book> : {}) } as Book;
  book.since ??= o.now();
  if (o.judge) book.attentionSince ??= o.now();
  const cache = book.attention ??= {}, index = book.index ??= {};
  const save = () => {
    book.notes = book.notes.filter((note, index) => !over(note) || index >= book.notes.length - 200);
    for (const [key, at] of Object.entries(book.seen)) if (o.now() - at > 30 * DAY) delete book.seen[key];
    for (const [key, item] of Object.entries(index)) if (o.now() - item.at > 30 * DAY) delete index[key];
    for (const [key, item] of Object.entries(cache)) if (o.now() - item.at >= DAY) delete cache[key];
    writeFileSync(`${file}.new`, JSON.stringify(book), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };
  save();
  let host: Host | undefined, closed = false, last = 0, asking: Promise<void> | undefined, shown = "";
  const attention = sessionAttention({ judge: o.judge, attentionTimeoutMs: o.attentionTimeoutMs, now: o.now, cache,
    review: (task, signal) => reviewSession(pack, index[task.key], task, o.judge, signal),
    changed() { save(); host?.changed(); } });
  const reasonOf = (text: string) => {
    const t = host?.translate?.() ?? chinese;
    return text.startsWith("没送到：") ? t("{0}：{1}", t("没送到"), fixed(t, text.slice(4))) : fixed(t, text);
  };
  /** 每台上次说的。 */
  let known: Array<{ site: string; deviceId?: string; list: Heard[] }> = [];
  /** 正在办的那句：什么时候再试，试了几次，连着几次说没收到。 */
  const going = new Map<string, { next: number; tries: number; lost: number; on: boolean; current?: () => boolean }>();
  const previews = sessionPreviews();

  const site = (name: string) => o.sites().find(one => one.name === name);
  const noteSite = (note: Note) => note.deviceId ? o.sites().find(one => one.id === note.deviceId) : site(note.site);
  const all = () => known.flatMap(({ site, deviceId, list }) => list.map(heard => ({ site, deviceId, heard })));
  const subjectOf = (deviceId: string | undefined, heard: Heard) =>
    deviceId ? sessionKey(deviceId, heard) : undefined;
  const turnVersion = (key: string, heard: Heard) => createHash("sha256").update(JSON.stringify([key, heard.cwd, heard.promptAt, heard.ended])).digest("hex");
  const stableKey = (id: string | undefined, heard: Heard) => subjectOf(id, heard) ?? keyOf(heard);
  const locate = (found: { site: string; deviceId?: string }) => found.deviceId ? o.sites().find(one => one.id === found.deviceId) : site(found.site);
  const latest = (key: string) => book.notes.findLast(note => note.key === key);
  function refresh(): Promise<void> {
    return asking ??= Promise.all(o.sites().map(async one => ({ site: one.name, deviceId: one.id,
      list: await one.ask({ do: "list" }, 8000).catch(() => []) as Heard[] })))
      .then(lists => {
        if (closed) return;
        const previous = new Map(all().flatMap(({ deviceId, heard }) => {
          const key = subjectOf(deviceId, heard);
          return key ? [[key, heard] as const] : [];
        }));
        known = lists;
        let dirty = false;
        for (const { deviceId, heard } of all()) {
          const key = subjectOf(deviceId, heard), before = key && previous.get(key);
          if (key) {
            const next = mergeSession(index[key], heard);
            if (JSON.stringify(next) !== JSON.stringify(index[key])) { index[key] = next; dirty = true; }
          }
          if (key && before && (heard.stopAt > before.stopAt || heard.ended && !before.ended)) host?.sessionStopped?.(key);
        }
        if (dirty) save();
        updateAttention();
      }).finally(() => { asking = undefined; last = Date.now(); });
  }
  function match(key: string) {
    const matches = all().filter(one => key.startsWith("session:") ? subjectOf(one.deviceId, one.heard) === key : keyOf(one.heard) === key);
    return matches.length === 1 ? matches[0] : undefined;
  }
  async function find(key: string) {
    if (!match(key)) await refresh();
    return match(key);
  }

  // —— 送话 ——

  function apply(note: Note, update: Omit<ContinuationUpdate, "message_id">): void {
    if (over(note)) return;
    const approval = update.status === "waiting_approval" && update.approval?.id !== note.answered ? update.approval : undefined;
    // 刚点过的那条，它还没反应过来，别又弹一次。
    const status = update.status === "waiting_approval" && update.approval && !approval ? "running" : update.status;
    const reason = update.reason ? redactSensitiveText(update.reason).slice(0, 300) : undefined;
    if (status === note.status && reason === note.reason && JSON.stringify(approval) === JSON.stringify(note.approval)) return;
    Object.assign(note, { status, reason, approval, said: status === "completed" && update.text ? replyTail(update.text) : note.said, changed: o.now() });
    save();
    previews.changed(note.id, over(note));
    updateAttention();
    host?.changed();
  }
  async function step(note: Note, turn: { next: number; tries: number; lost: number; current?: () => boolean }): Promise<void> {
    const there = noteSite(note), again = () => { turn.next = Date.now() + wait(turn.tries++); };
    const target = { agent: note.heard.agent as ExternalAgent, session_id: note.heard.id, cwd: note.heard.cwd };
    if (note.handed) {
      const watching = previews.watching(note.id);
      turn.next = Date.now() + Math.min(wait(0), 2000);
      const update = there && await there.ask({ do: "status", message_id: note.id, ...(watching && { preview: note.heard.id }) }, 5000).catch(() => undefined);
      // 没连着就等它回来，不当成没送到。
      if (update === null && ++turn.lost >= 3) apply(note, note.actor
        ? { status: "sending", reason: "这句可能已经送到，正在向原电脑核查" }
        : { status: "failed", reason: `没送到：${note.reason ?? "那台电脑说没收到"}` });
      else if (!closed && isContinuationUpdate(update) && update.message_id === note.id) {
        turn.lost = 0;
        apply(note, update);
        if (watching && update.status === "running") {
          turn.next = Date.now() + Math.min(wait(0), 250);
          if (update.text) previews.changed(note.id, false, replyTail(update.text, 16_000));
        }
      }
      return;
    }
    if (o.now() - note.at > PATIENT) return apply(note, { status: "failed", reason: `等了 10 分钟，${there ? "它一直没停下" : "那台电脑一直没连上"}，这句没送` });
    if (!there) { apply(note, { status: "sending", reason: "那台电脑没连着，连上就送" }); return again(); }
    const settings = note.extras?.settings;
    const can = await there.ask({ do: "inspect", target, ...(settings ? { composer: true } : {}) }, 8000).catch(() => undefined) as ContinuationCapability | undefined;
    if (closed) return;
    if (can && !can.can_reply) return apply(note, { status: "failed", reason: can.reason || "现在送不进去" });
    if (!can || can.busy) { apply(note, { status: "sending", reason: can ? "它还在干活，停下就送" : "那台电脑没回音，再问问" }); return again(); }
    if (settings) {
      const problem = checkSettings(target.agent, settings, can);
      if (problem) return apply(note, { status: "failed", reason: problem });
    }
    if (note.version) {
      const list = await there.ask({ do: "list" }, 8000).catch(() => undefined);
      if (closed) return;
      if (!turn.current?.()) return apply(note, { status: "failed", reason: "回话入口已经失效，这句没送" });
      if (!Array.isArray(list)) return again();
      const found = (list as Heard[]).find(one => one.agent === note.heard.agent && one.id === note.heard.id);
      if (!found || turnVersion(note.key, found) !== note.version || noteSite(note)?.id !== note.deviceId) {
        return apply(note, { status: "failed", reason: "原会话已经变了，这句没送" });
      }
    }
    if (note.extras?.files && !note.prompt) {
      const active = () => !closed && !!turn.current?.() && noteSite(note)?.id === note.deviceId;
      try {
        const files = await deliverFiles(o.attachments!(), note.extras.files, there, active);
        if (!active()) throw new Refused("会话连接已变");
        note.prompt = [note.text, ...files.lines].filter(Boolean).join("\n");
        if (files.images.length && ["codex", "antigravity"].includes(target.agent)) note.images = files.images;
      } catch {
        return apply(note, { status: "failed", reason: "附件没能传到原电脑，这句没送。请检查连接和文件后重试。" });
      }
    }
    // 先记下再送：送到一半断了，只去问，不重发。
    note.handed = true;
    save();
    try {
      const update = await there.ask({ do: "send", ...(note.version ? { expectedPromptAt: note.heard.promptAt } : {}), input: { ...target, message_id: note.id, text: note.prompt ?? note.text, ...(settings ? { settings } : {}), ...(note.images ? { images: note.images } : {}) } }, 45_000) as ContinuationUpdate;
      if (update.status === "sending" && update.reason) { note.handed = false; save(); apply(note, { status: "sending", reason: "它还在干活，停下就送" }); return again(); }
      apply(note, update);
    } catch (error) { note.reason = words(error); save(); }
  }
  const checkText = (text: string) => {
    if (!text.trim() || text.length > 4000) throw new Refused("话是空的，或者太长");
    if (text.trimStart().startsWith("/")) throw new Refused("/ 开头的是命令，要在电脑上打");
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw new Refused("里面有终端不认的字符");
  };
  async function say(key: string, body: Record<string, unknown>) {
    const { text, client_message_id: client } = body;
    if (typeof text !== "string" || !text.trim() || text.length > 4000 || typeof client !== "string" || !/^[\w-]{8,100}$/.test(client)) throw new SyntaxError("话是空的，或者太长");
    const said = text.trim();
    const hit = await find(key), there = hit && locate(hit);
    if (!hit || !there) throw new Refused("那台电脑没连着，或者没有这个会话了");
    const original = keyOf(hit.heard);
    key = stableKey(hit.deviceId, hit.heard);
    const before = book.notes.find(note => !note.actor && (note.key === key || note.key === original && note.site === hit.site) && note.client === client);
    const answer = (note: Note) => ({ value: viewOf(note), did: before ? undefined : `主人给自己的 ${NAMES[note.heard.agent]} 回了一句（${note.heard.project}）${note.status === "failed" ? "，没送到" : ""}` });
    if (before) { if (before.text !== said) throw new Refused("这句的编号用过了"); return answer(before); }
    checkText(said);
    const pending = latest(key) ?? book.notes.findLast(note => note.key === original && note.site === hit.site);
    if (pending && !over(pending)) throw new Refused("上一句它还没办完，等它停下再说");
    const { heard } = hit, note: Note = { id: crypto.randomUUID(), client, key, site: hit.site, deviceId: there.id, heard: forNote(heard), text: said, status: "sending", handed: false, at: o.now(), changed: o.now() };
    // 先占住位置，两台设备一起按也只有一句。
    book.notes.push(note);
    const turn = { next: Infinity, tries: 0, lost: 0, on: false };
    updateAttention();
    going.set(note.id, turn);
    const can = await there.ask({ do: "inspect", target: { agent: heard.agent as ExternalAgent, session_id: heard.id, cwd: heard.cwd } }, 8000).catch(() => undefined) as { can_reply: boolean; reason?: string } | undefined;
    if (can && !can.can_reply) apply(note, { status: "failed", reason: can.reason || "现在送不进去" });
    else { book.seen[key] = Math.max(book.seen[key] ?? 0, heard.stopAt); turn.next = 0; }
    save();
    host?.changed();
    return answer(note);
  }

  async function replySession(key: string, version: string, text: string, client: string, actor: string, current: () => boolean, extras?: ReplyExtras): Promise<AppSessionMessage> {
    if (text || !extras?.files) checkText(text);
    await refresh();
    const files = extras?.files && o.attachments?.().pick(extras.files);
    if (extras?.files && !files) throw new Refused("现在收不了附件");
    if (extras?.settings) {
      const hit = match(key), there = hit && locate(hit);
      if (!hit || !there || version !== turnVersion(key, hit.heard)) throw new Refused("原会话已经变了，请重新打开");
      const target = { agent: hit.heard.agent as ExternalAgent, session_id: hit.heard.id, cwd: hit.heard.cwd };
      const can = await there.ask({ do: "inspect", target, composer: true }, 8000).catch(() => undefined) as ContinuationCapability | undefined;
      if (!can?.can_reply || can.busy) throw new Refused(can?.reason || "原会话暂时不能调整设置");
      const problem = checkSettings(hit.heard.agent, extras.settings, can);
      if (problem) throw new Refused(problem);
    }
    if (!current()) throw new Refused("这个入口的凭据已经失效");
    const before = book.notes.find(note => note.actor === actor && note.client === client);
    if (before) {
      if (before.key !== key || before.text !== text || before.version !== version || JSON.stringify(before.extras) !== JSON.stringify(extras)) throw new Refused("这句的编号用过了");
      return viewOf(before);
    }
    const hit = match(key);
    const there = hit && locate(hit);
    if (!hit || !there?.id || hit.heard.ended || version !== turnVersion(key, hit.heard)) throw new Refused("原会话已经变了，请重新打开");
    if (files && there.id !== "local" && !there.transfer) throw new Refused("原电脑暂时收不了附件");
    const pending = latest(key) ?? book.notes.findLast(note => note.site === hit.site && note.key === keyOf(hit.heard));
    if (pending && !over(pending)) throw new Refused("上一句它还没办完，等它停下再说");
    const note: Note = { id: crypto.randomUUID(), actor, client, key, version, site: hit.site, deviceId: there.id, heard: forNote(hit.heard),
      extras, display: files ? [text, ...files.map(f => "附件：" + f.name)].filter(Boolean).join("\n").slice(0, 4000) : undefined,
      text, status: "sending", handed: false, at: o.now(), changed: o.now() };
    book.notes.push(note);
    book.seen[key] = Math.max(book.seen[key] ?? 0, hit.heard.stopAt);
    updateAttention();
    save();
    going.set(note.id, { next: 0, tries: 0, lost: 0, on: false, current });
    host?.changed();
    return viewOf(note);
  }

  // 新会话的第一句已经在执行端发出。把它接到原有的回执、授权与续聊流程，不再发送。
  const direct = directChats(o, refresh, all, (site, { heard, update }, body, actor) => {
    if (closed) throw new Refused("会话插件已经关闭，请重新打开");
    const key = subjectOf(site.id, heard)!;
    const before = book.notes.find(note => note.id === update.message_id);
    if (before) {
      if (before.key !== key || before.actor !== actor || before.client !== body.requestId) throw new Refused("这句的编号用过了");
      return key;
    }
    const note: Note = { id: update.message_id, actor, client: body.requestId, key, site: site.name, deviceId: site.id,
      ...(body.agent === "codex" && { extras: { settings: { model: body.model, effort: body.effort, speed: body.speed } } }),
      heard: forNote(heard), text: redactSensitiveText(body.text).slice(0, 4000), status: "sending", handed: true, at: heard.promptAt, changed: o.now() };
    book.notes.push(note);
    save();
    apply(note, update);
    if (!over(note)) going.set(note.id, { next: 0, tries: 0, lost: 0, on: false });
    return key;
  });

  // —— 卡 ——

  // 续聊回执与本机的停下记录可能差几秒，两边只认一次。
  const sameReply = (note: Note, heard: Heard) => note.changed >= heard.promptAt && heard.stopAt < note.changed + MINUTE;
  const expired = (approval: ApprovalPrompt, now: number) => approval.expires_at && Date.parse(approval.expires_at) <= Math.min(Date.now(), now);

  function liveSessions() {
    const live = new Map(all().map(({ deviceId, heard }) => [stableKey(deviceId, heard), heard])), now = o.now();
    // 那台断开了，送话的结果照样要说。
    for (const note of book.notes) if (!live.has(note.key) && now - note.changed < DAY) live.set(note.key, { ...note.heard, ended: true });
    return [...live];
  }
  function completedText(note: Note, heard: Heard) {
    // 转录还没更新时不能借用上一轮的回复。
    const logged = heard.stopAt > note.heard.stopAt || heard.promptAt >= note.at;
    return note.said ?? (logged ? heard.said : "");
  }
  const visible = (key: string) => visibility(pack, key, index[key]);
  function completion(key: string, heard: Heard, note = latest(key)): Reply | undefined {
    const now = o.now(), seen = book.seen[key] ?? 0;
    const since = Math.max(book.since, book.attentionSince ?? 0);
    if (note && !over(note) || visible(key) === "hidden" || (index[key]?.at ?? 0) > Math.max(heard.promptAt, heard.stopAt, note?.changed ?? 0)) return;
    if (note && sameReply(note, heard) && now - note.changed < DAY) {
      if (note.status !== "completed" || note.changed <= seen || note.changed < since) return;
      const reply = completedText(note, heard);
      if (silentHeartbeat(reply) || o.judge && !reply.trim()) return;
      return { key, at: note.changed, request: note.text, reply };
    }
    if (heard.ended || heard.busy || heard.stopAt <= Math.max(heard.promptAt, since, seen) || now - heard.stopAt >= DAY) return;
    if (silentHeartbeat(heard.said) || o.judge && !heard.said.trim()) return;
    return { key, at: heard.stopAt, request: heard.request ?? "", reply: heard.said };
  }
  function updateAttention() {
    if (!closed && o.judge) attention.update(liveSessions().flatMap(([key, heard]) => completion(key, heard) ?? []));
  }
  function cardsOf(time: (at: number) => string): AppCard[] {
    const t = host?.translate?.() ?? chinese, now = o.now();
    return liveSessions().flatMap(([key, heard]): AppCard[] => {
      const note = latest(key), name = NAMES[heard.agent] ?? heard.agent;
      const base = { schema: "app.card.v1" as const, id: `agent_session:${key}`, subject_ref: { type: "agent_session" as const, id: key }, headline: heard.title, source: [heard.project, heard.branch, fixed(t, heard.host)].filter(Boolean).join(" · "), facts: [{ key: "project", label: t("项目"), value: heard.project }, { key: "agent", label: "AI", value: name }], risk: "low" as const,
        primary_navigation: { label: t("看会话"), action: "open_session" as const }, resume_command: resume(heard) };
      if (note && !over(note)) {
        if (note.status !== "waiting_approval") return [];
        const { approval } = note;
        if (!approval) return [{ ...base, kind: "decide", tone: "problem", label: `${name} · ${t("在等你批准")}`, body: reasonOf(note.reason ?? "") || t("要到电脑上它自己的终端里点"), secondary: [], updated_at: time(note.changed) }];
        if (expired(approval, now)) return [];
        const allows = approval.options.filter(option => option.kind !== "deny"), once = allows.find(option => option.kind === "allow_once");
        return [{ schema: "app.card.v1", id: `approval:session:${note.id}:${approval.id}`.slice(0, 500), kind: "decide", tone: "problem", intent: "session_approval", label: `${name} · ${t("要你批准")}`, subject_ref: base.subject_ref,
          headline: /^(bash|command|exec|execute|shell|run_command)/i.test(approval.tool) ? t("{0} 想跑一条命令", name) : /^(edit|write|multiedit|notebookedit|file|apply_patch)/i.test(approval.tool) ? t("{0} 想改文件", name) : t("{0} 想用 {1}", name, approval.tool || t("一个工具")),
          source: base.source, facts: base.facts, ...(approval.detail ? { body: approval.detail } : {}),
          choices: allows.map(({ id, kind, rule }) => ({ id, label: { allow_once: t("只这一次"), allow_session: t("这个会话都行"), allow_always: t("以后都行"), deny: "" }[kind], ...(rule ? { detail: rule } : {}), risk: kind === "allow_once" ? "low" as const : "high" as const })),
          ...(once ? { default_choice: once.id } : {}), risk: "high", primary: { label: t("同意"), decision: "approve" }, secondary: approval.options.some(option => option.kind === "deny") ? [{ label: t("不同意"), decision: "reject" }] : [],
          ...(approval.expires_at ? { expires_at: approval.expires_at } : {}), updated_at: time(note.changed) }];
      }
      const seen = book.seen[key] ?? 0, later: AppCard["secondary"] = [{ label: t("先不看"), decision: "approve" }];
      // 从手机送进去的那一轮，做完马上说。hook 记的停下时间会差一点，算同一次。
      if (note?.status === "failed" && sameReply(note, heard) && now - note.changed < DAY) {
        if (note.changed <= seen) return [];
        return [{ ...base, kind: "delivered", tone: "problem", label: `${name} · ${t("没送到")}`, body: `${reasonOf(note.reason ?? t("没说原因"))}\n${t("你说的是：{0}", note.text.slice(0, 300))}`, secondary: later, updated_at: time(note.changed) }];
      }
      const result = completion(key, heard, note);
      if (!result || result.at !== note?.changed && now - result.at < QUIET) return [];
      const asks = attention.get(result);
      if (asks === undefined) return [];
      const body = summarizeAgentReply(result.reply);
      return [{ ...base, kind: asks ? "decide" : "delivered", tone: asks ? "wait" : "done", label: `${name} · ${asks ? t("在问你") : t("跑完了")}`, ...(body && body !== base.headline ? { body } : {}), secondary: later, updated_at: time(result.at) }];
    });
  }

  // —— 页面 ——

  const iso = (at: number) => new Date(at).toISOString();
  function viewOf(note: Note, turn?: number) {
    return { message_id: note.id, client_message_id: note.client, status: note.status, ...(note.reason ? { reason: reasonOf(note.reason) } : {}), ...(turn ? { turn_seq: turn } : { text: note.display ?? note.text }), ...(note.approval ? { approval: note.approval } : {}), created_at: iso(note.at), updated_at: iso(note.changed) };
  }
  async function detail(key: string, composer = false): Promise<WorkspaceSession | undefined> {
    const hit = await find(key), there = hit && locate(hit);
    if (!hit || !there) return undefined;
    const { heard } = hit, originalKey = keyOf(heard), subjectKey = subjectOf(hit.deviceId, heard);
    const notes = book.notes.filter(note => note.key === subjectKey || note.key === originalKey && note.site === hit.site).slice(-20);
    const pending = notes.at(-1), waiting = pending && !over(pending);
    const [turns, can] = await Promise.all([
      there.ask({ do: "read", agent: heard.agent, id: heard.id, withImages: composer, withReplies: composer && heard.agent === "codex" }, 20_000) as Promise<Exchange[] | null>,
      waiting ? { can_reply: false,
        ...(composer && heard.agent === "codex" && pending.extras?.settings && { directSettings: pending.extras.settings }),
        reason: reasonOf(pending.reason ?? "上一句它还在办，请等它停下再说") } : (there.ask({ do: "inspect", composer, target: { agent: heard.agent as ExternalAgent, session_id: heard.id, cwd: heard.cwd } }, 8000) as Promise<WorkspaceSession["continuation"]>).catch(error => ({ can_reply: false, reason: words(error) })),
    ]);
    if (!turns) return undefined;
    const taken = new Map<number, string>();
    const uploads: Record<string, SessionUpload> = {};
    // 送进去的话已经在对话里了，认出是哪一轮，页面上就不会出现两遍。
    const messages = notes.toReversed().map(note => {
      // 只认中枢实际收到的文件，不拿会话文本里的路径读文件。原件过期时仍有文字版文件名。
      if (composer && note.extras?.files?.length && o.attachments) {
        const store = o.attachments();
        const files = note.extras.files.flatMap(id => {
          const file = store.get(id);
          return file ? [{ id, kind: file.kind, name: redactSensitiveText(file.name) }] : [];
        });
        if (files.length === note.extras.files.length) uploads[note.id] = { text: redactSensitiveText(note.text), files };
      }
      const prompt = redactSensitiveText(note.prompt ?? note.text).slice(0, 4000);
      const at = turns.findLastIndex((turn, i) => {
        if (taken.has(i) || !turn.user || turn.at < note.at - 5 * MINUTE) return false;
        // Codex 的图片开头和内容已被转录过滤，结尾还可能跟在这次发送的文件说明之后。
        const user = note.images?.length ? turn.user.replace(/(?:\s*<\/image>)+\s*$/i, "") : turn.user;
        return same(user, prompt);
      });
      if (at >= 0) {
        taken.set(at, note.id);
        if (note.display) turns[at] = { ...turns[at], user: redactSensitiveText(note.display) };
      }
      return viewOf(note, at + 1);
    }).reverse();
    return {
      contract: "app.agent_session.v1", id: key, ...(subjectKey ? { subject_key: subjectKey, version: turnVersion(subjectKey, heard) } : {}), agent: heard.agent as ExternalAgent, project: heard.project, branch: heard.branch, machine: heard.host, title: heard.title, open: !heard.ended, last_active_at: iso(Math.max(heard.promptAt, heard.stopAt)), resume_command: resume(heard),
      ...(Object.keys(uploads).length ? { uploads } : {}),
      continuation: can, messages, turns: turns.map((turn, i) => ({
        seq: i + 1, at: iso(turn.at),
        ...(taken.has(i) ? { message_id: taken.get(i)! } : {}),
        ...(turn.user ? { user: turn.user } : {}),
        ...(turn.assistant ? { assistant: turn.assistant } : {}),
        ...(composer && turn.previews?.length ? { previews: turn.previews } : {}),
      })),
    };
  }
  const recent = () => all().map(one => ({ ...one, at: Math.max(one.heard.promptAt, one.heard.stopAt) }))
    .sort((a, b) => b.at - a.at).slice(0, 50);

  /** 只推送名单里能打开的会话编号和时间。看过正文不会替主人答复，也不撤销审批卡。 */
  function sessionMarks(): [string, number][] {
    return recent().flatMap(({ deviceId, heard }): [string, number][] => {
      const key = stableKey(deviceId, heard), note = latest(key);
      if (note && !over(note)) {
        if (note.status !== "waiting_approval" || note.approval && expired(note.approval, o.now())) return [];
        return [[key, note.changed]];
      }
      if (visible(key) !== "visible") return [];
      const receipt = note && sameReply(note, heard) ? note : undefined;
      if (receipt ? receipt.status === "completed" && silentHeartbeat(completedText(receipt, heard)) : silentHeartbeat(heard.said)) return [];
      const at = receipt ? receipt.changed
        : heard.stopAt > heard.promptAt && heard.said ? heard.stopAt : 0;
      return at > book.since && at > (book.seen[key] ?? 0) ? [[key, at]] : [];
    });
  }
  function asksOwner(id: string | undefined, heard: Heard) {
    const row = completion(stableKey(id, heard), heard);
    return !!row && visible(row.key) === "visible" && attention.get(row) === true;
  }
  function takeoverHints() {
    const now = o.now(), sessions = all();
    return sessions.flatMap(({ site, deviceId, heard }) => {
      const key = subjectOf(deviceId, heard);
      if (!key || visible(key) !== "visible" || silentHeartbeat(heard.said) || heard.ended || heard.busy !== false || heard.stopAt <= heard.promptAt || now - heard.stopAt < 30 * MINUTE || now - heard.stopAt >= DAY) return [];
      const last = latest(key) ?? book.notes.findLast(note => note.site === site && note.key === keyOf(heard));
      if (last && !over(last) || sessions.some(one => one.deviceId === deviceId && one.heard.cwd === heard.cwd && one.heard.busy)) return [];
      return [{ key, title: heard.title, project: heard.project, machine: heard.host, at: heard.stopAt }];
    }).sort((a, b) => b.at - a.at).slice(0, 3);
  }
  async function list(): Promise<AppAgentSessionList> {
    await refresh();
    return { contract: "app.agent_session_list.v1", sessions: recent().map(({ heard, site, deviceId, at }) => {
      const summary = summarizeAgentReply(heard.said);
      return { id: keyOf(heard), subject_key: subjectOf(deviceId, heard), agent: heard.agent as ExternalAgent, project: heard.project, project_id: o.project?.(site, heard.cwd), branch: heard.branch, machine: heard.host, machine_key: deviceId, title: heard.title, ...(summary && summary !== heard.title ? { summary } : {}), open: !heard.ended, asking: asksOwner(deviceId, heard), busy: heard.busy, last_active_at: iso(at) };
    }) };
  }

  const pack: Package = {
    id: "remote", actions: [], replySession,
    sessionEvents(query, signal, current) {
      const key = query.get("session") ?? "", note = latest(key);
      if (closed || !note || !note.deviceId || note.heard.agent !== "claude" || note.id !== query.get("message") ||
          subjectOf(note.deviceId, note.heard) !== key || !current()) return new Response(null, { status: 204 });
      const turn = going.get(note.id);
      if (turn && note.handed) turn.next = 0;
      return previews.open(note.id, signal, current, over(note));
    },
    createSession(input, actor, claim) {
      checkText(input.text);
      return direct.createSession(input, actor, () => {
        if (closed) throw new Refused("会话插件已经关闭，请重新打开");
        return claim();
      });
    },
    async reviewSessions() {
      await refresh();
      return all().flatMap(({ site, deviceId, heard }) => {
        const key = subjectOf(deviceId, heard);
        return key ? [{ key, title: heard.title, project: heard.project, machine: site }] : [];
      }).slice(0, 50);
    },
    async reviewTarget(key) {
      if (!/^session:[0-9a-f]{64}$/.test(key)) return undefined;
      await refresh();
      const hit = all().find(one => subjectOf(one.deviceId, one.heard) === key);
      const nodeId = hit && locate(hit)?.id;
      return hit && nodeId ? { nodeId, cwd: hit.heard.cwd, authorAgent: hit.heard.agent } : undefined;
    },
    async reviewCommitEvidence(key) {
      if (!/^session:[0-9a-f]{64}$/.test(key)) return [];
      await refresh();
      const hit = match(key), there = hit && locate(hit);
      const evidence = hit && there?.commitEvidence ? await there.ask({ do: "commitEvidence", agent: hit.heard.agent, id: hit.heard.id }, 8000).catch(() => []) : [];
      return Array.isArray(evidence) ? evidence.filter(isCommitEvidence).slice(0, 128) : [];
    },
    async takeoverSession(key) {
      if (!/^session:[0-9a-f]{64}$/.test(key)) return undefined;
      await refresh();
      const hit = match(key), there = hit && locate(hit);
      if (!hit || !there?.id) return undefined;
      const { heard } = hit;
      const note = latest(key) ?? book.notes.findLast(note => note.site === hit.site && note.key === keyOf(heard));
      const pending = !!note && !over(note);
      const transcript = !pending && heard.busy === false && heard.stopAt >= heard.promptAt
        ? await there.ask({ do: "read", agent: heard.agent, id: heard.id }, 8000).catch(() => null) as Exchange[] | null : null;
      const lastOwner = transcript?.findLast(one => one.user)?.user;
      const evidence = lastOwner && there.createdFileEvidence
        ? await there.ask({ do: "createdFileEvidence", agent: heard.agent, id: heard.id }, 8000).catch(() => []) : undefined;
      const createdFiles = Array.isArray(evidence) ? evidence.filter(isCreatedFileEvidence).slice(0, 128) : undefined;
      return { nodeId: there.id, cwd: heard.cwd, authorAgent: heard.agent, agent: heard.agent, id: heard.id,
        promptAt: heard.promptAt, stopAt: heard.stopAt, busy: heard.busy, pending, lastOwner, createdFiles, version: turnVersion(key, heard) };
    },
    open(given) {
      host = given;
      // 上次还没交出去的不替他补送：过了这么久，他可能已经改主意了。
      for (const note of book.notes) if (!over(note)) { if (note.handed) going.set(note.id, { next: 0, tries: 0, lost: 0, on: false }); else apply(note, { status: "failed", reason: "玄武中途重启了，这句没送出去" }); }
    },
    tick() {
      previews.prune();
      attention.pump();
      if (Date.now() - last >= (o.pace ?? 10_000) && !asking) void refresh();
      for (const [id, turn] of going) {
        const note = book.notes.find(one => one.id === id);
        if (!note || over(note)) { going.delete(id); continue; }
        if (turn.on || Date.now() < turn.next) continue;
        turn.on = true;
        void step(note, turn).catch(error => { turn.next = Date.now() + 5000; console.error("[core] 往会话里送话出错", error); }).finally(() => { turn.on = false; });
      }
      // 满两分钟、过一天，都没有别的动静来叫。
      const now = JSON.stringify([cardsOf(iso), sessionMarks()]);
      if (now !== shown) { shown = now; host?.changed(); }
    },
    close() { closed = true; previews.prune(true); attention.close(); },
    page: {
      name: "会话",
      // 名单有几十条，点开这一页才拿。
      view: () => ({ asking: all().filter(({ deviceId, heard }) => asksOwner(deviceId, heard)).length, sessionMarks: sessionMarks(), takeoverHints: takeoverHints() }),
      async show(item) {
        if (!item) return await list();
        if (item === "new") return await direct.options();
        const got = await detail(item, true);
        if (!got) throw new Refused("那台电脑没连着，或者没有这个会话了");
        return got;
      },
      async press() { throw new Refused("网页上只能看。要回一句，用手机、桌宠，或者到那台电脑上接着说"); },
    },
    phone: {
      cards: cardsOf,
      async press(card, { decision, choice_id }) {
        const key = card.subject_ref.id, note = latest(key), name = NAMES[note?.heard.agent ?? (await find(key))?.heard.agent ?? key.split(":")[0]];
        if (card.intent !== "session_approval") {
          if (decision !== "approve") throw new Refused("这张卡没有这个选项");
          book.seen[key] = Math.max(o.now(), note?.changed ?? 0);
          updateAttention();
          save();
          return `主人看过了 ${name} 那个会话的提醒`;
        }
        const approval = note?.approval, option = decision === "reject" ? approval?.options.find(one => one.kind === "deny") : approval?.options.find(one => one.kind !== "deny" && (choice_id === undefined ? one.kind === "allow_once" : one.id === choice_id));
        const there = note && noteSite(note);
        if (!note || !approval || !there) throw new Refused("这个批准已经过去了，或者那台电脑没连着");
        if (!option || (decision !== "approve" && decision !== "reject")) throw new Refused("这张卡没有这个选项");
        try { await there.ask({ do: "approve", answer: { message_id: note.id, approval_id: approval.id, option: option.id } }, 10_000); } catch (error) { throw new Refused(words(error)); }
        note.answered = approval.id;
        apply(note, { status: "running" });
        return `主人${option.kind === "deny" ? "没同意" : "同意了"} ${name} 在自己会话里要做的：${approval.detail.slice(0, 200)}`;
      },
      async ask(path, body) {
        if (path === "agent-sessions" && !body) return { value: await list() };
        const [, id, act] = /^agent-sessions\/([^/]+)(\/messages)?$/.exec(path) ?? [];
        if (!id || !!act !== !!body) return undefined;
        const key = decodeURIComponent(id);
        if (body) return await say(key, body);
        const value = await detail(key);
        return value && { value };
      },
    },
  };
  return registerSessions(pack, key => !closed && match(key) ? index[key] : undefined);
}
