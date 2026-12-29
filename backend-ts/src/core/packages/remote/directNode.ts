import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { replyTail } from "./attentionText.ts";
import { displayTitleLine } from "../../../app/agentSessionSummary.ts";
import { nativeOptions, type ExternalSessionProvider } from "../../../app/sessionContinuationExecutor.ts";
import type { ContinuationApprovalAnswer, ContinuationInput, ContinuationUpdate } from "../../../app/sessionContinuationTypes.ts";
import { replyModels, settingsProblem, type ReplyModel, type ReplySettings } from "../../../app/sessionReplySettings.ts";
import { isApprovalPrompt } from "../../../providers/core/approvalPrompt.ts";
import type { ProviderEvent } from "../../../providers/types.ts";
import { redactSensitiveText } from "../../../util/redact.ts";
import { DAY } from "../../clock.ts";
import type { FileDoor } from "../files.ts";
import type { Session } from "../sessions.ts";
import type { Exchange, Heard, Mouth } from "./ear.ts";

export const directAgentIds = ["codex", "claude", "antigravity"] as const;
export type DirectAgent = { id: typeof directAgentIds[number]; models: ReplyModel[] };
export type DirectStart = ReplySettings & { message_id: string; agent: DirectAgent["id"]; folder: string; text: string };
export type DirectResult = { heard: Heard; update: ContinuationUpdate };
type Options = { dir: string; door: FileDoor; now(): number; providers(): Partial<Record<string, ExternalSessionProvider>> };
type Entry = ReplySettings & {
  hash: string; agent: DirectStart["agent"]; cwd: string; id?: string; title: string;
  at: number; promptAt: number; stopAt: number; update: ContinuationUpdate;
  /** 原生记录还没落盘时给列表和详情的首句。 */
  prompt: string;
};
export type DirectSession = Session & { direct?: Entry };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const done = ({ status }: ContinuationUpdate) => status === "completed" || status === "failed";
const key = (agent: string, id: string) => agent + ":" + id;
const uncertain = "没能确认这次新会话的结果，请在原电脑查看。不会自动再开一次。";

/** 只有主人从工作台点名新开的会话进这里。先记请求，再发首句，掉线只核对原来的编号。 */
export function openDirectNode(o: Options) {
  const base = realpathSync(o.dir), dir = join(base, "remote", "direct");
  const byMessage = new Map<string, Entry>(), registered = new Map<string, Entry>();
  const opening = new Map<string, { hash: string; result: Promise<Entry> }>();
  const pending = new Map<string, ExternalSessionProvider>();
  // 以原生记录为准。为防写入延迟，最近的续聊只在内存里暂存，重复提问按消息编号区分。
  const recent = new WeakMap<Entry, Array<Exchange & { message_id: string }>>();
  const save = (row: Entry) => {
    const path = join(dir, row.update.message_id + ".json");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // 不把审批细节、工具输出或完整聊天另存一份。
    const { approval, ...update } = row.update;
    const snapshot = { ...row, prompt: row.prompt.slice(0, 500), update: { ...update, text: update.text && replyTail(update.text) } };
    writeFileSync(path + ".new", JSON.stringify(snapshot), { mode: 0o600 });
    renameSync(path + ".new", path);
  };
  if (existsSync(dir)) for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || !uuid.test(name.slice(0, -5))) continue;
    const row = JSON.parse(readFileSync(join(dir, name), "utf8")) as Entry;
    const { message_id } = row.update;
    if (message_id + ".json" !== name) throw new Error("新会话的登记编号对不上");
    if (!done(row.update) || row.promptAt > row.stopAt) {
      if (!done(row.update)) row.update = { message_id, status: "failed", reason: uncertain };
      row.stopAt = row.promptAt;
      save(row);
    }
    byMessage.set(message_id, row);
    if (row.id) registered.set(key(row.agent, row.id), row);
  }

  function permitted(cwd: string) {
    if (cwd === "/" || cwd === o.door.home || cwd === base || cwd.startsWith(base + sep) || o.door.why(cwd)) return false;
    try { return realpathSync(cwd) === cwd && statSync(cwd).isDirectory(); } catch { return false; }
  }
  function resolve(folder: string) {
    const cwd = folder.replace(/^~(?=\/|$)/, () => o.door.home);
    if (!isAbsolute(cwd) || !permitted(cwd)) throw new Error("原电脑上的项目目录不可用，或者没有权限");
    return cwd;
  }
  function provider(id: DirectAgent["id"]) {
    const p = o.providers()[id];
    return p?.id === id && p.createNativeSession && p.runtimeStatus?.().ready !== false ? p : undefined;
  }
  async function agents(): Promise<DirectAgent[]> {
    const entries = await Promise.all(directAgentIds.map(async id => {
      const p = provider(id);
      return p && { id, models: await replyModels(p, id) };
    }));
    return entries.filter((item): item is DirectAgent => !!item);
  }

  async function create(input: DirectStart, hash: string): Promise<Entry> {
    const { message_id, agent, model, folder, text, effort, speed } = input;
    const at = o.now();
    const row: Entry = { hash, agent, cwd: "", model, effort, speed, at, promptAt: at, stopAt: 0, title: displayTitleLine(text) || "新会话",
      prompt: redactSensitiveText(text).slice(0, 4000), update: { message_id, status: "sending" } };
    let p: ExternalSessionProvider;
    try {
      const ready = provider(agent);
      if (!ready) throw new Error("这台电脑现在不能用这个 AI 新开会话");
      p = ready;
      if (model || effort || speed) {
        const models = await replyModels(p, agent);
        // 用默认模型的能力校验，真正交给执行器时仍不指定模型。
        const why = settingsProblem(agent, { model: model ?? models.find(one => one.isDefault)?.id, effort, speed }, models);
        if (why) throw new Error(why);
      }
      row.cwd = resolve(folder);
    } catch (error) {
      row.update = { message_id, status: "failed", reason: "所选的 AI、模型或目录现在不可用" };
      row.stopAt = at;
      row.prompt = "";
      row.model = row.effort = row.speed = undefined;
      save(row);
      byMessage.set(message_id, row);
      throw error;
    }
    save(row);
    byMessage.set(message_id, row);
    let reply = "";
    const early: ProviderEvent[] = [];
    const onEvent = (event: ProviderEvent) => {
      if (done(row.update) || event.provider !== agent) return;
      // 有的 AI 在返回编号前就同步给了第一条进展或审批。
      if (!row.id) { early.push(event); return; }
      if (event.session?.sessionId && event.session.sessionId !== row.id ||
          event.session?.turnId && row.update.turn_id && event.session.turnId !== row.update.turn_id) return;
      const turn_id = event.session?.turnId ?? row.update.turn_id;
      const method = event.raw?.method;
      if (event.type === "error" || event.runEvent?.terminal && ["failed", "cancelled", "interrupted"].includes(event.runEvent.outcome)) {
        row.update = { message_id, turn_id, status: "failed", reason: "这次执行没完成，请查看原会话" };
      } else if (event.type === "done" || event.runEvent?.terminal) {
        row.update = { message_id, turn_id, status: "completed", text: replyTail(reply, 16_000) };
      } else if (event.runEvent?.kind === "approval_requested" || method === "approval/requested" || method === "herdr/permission_request") {
        const approval = isApprovalPrompt(event.approvalPrompt) ? event.approvalPrompt : undefined;
        if (approval) pending.set(message_id, p);
        row.update = { message_id, turn_id, status: "waiting_approval", approval, reason: approval ? "等你批准" : "请在原电脑上处理这次批准" };
      } else if (event.runEvent?.kind === "approval_resolved" || method === "approval/resolved") {
        row.update = { message_id, turn_id, status: "running" };
      } else {
        if (event.type === "text" && event.text) reply += event.text;
        if (agent === "antigravity" && event.type === "raw" && method === "item/completed" && event.text) reply = [reply, event.text].filter(Boolean).join("\n\n");
        if (reply.length > 32_000) reply = replyTail(reply, 24_000);
        return;
      }
      if (!row.update.approval) pending.delete(message_id);
      if (done(row.update)) row.stopAt = Math.max(o.now(), row.promptAt + 1);
      save(row);
    };
    try {
      const created = await p.createNativeSession!({ cwd: row.cwd, prompt: text, ...nativeOptions(row), onEvent });
      const id = created.provider_session_id;
      if (created.provider !== agent || !uuid.test(id) || registered.has(key(agent, id))) throw new Error(uncertain);
      row.id = id;
      row.update = { message_id, status: "running", turn_id: created.turn_id ?? created.provider_turn_id };
      registered.set(key(agent, id), row);
      save(row);
      for (const event of early.splice(0)) onEvent(event);
      return row;
    } catch {
      row.update = { message_id, status: "failed", reason: uncertain };
      row.stopAt = row.promptAt;
      save(row);
      throw new Error(uncertain);
    }
  }

  async function start(input: DirectStart) {
    const { message_id, agent, folder, text, model, effort, speed } = input;
    const customized = effort !== undefined || speed !== undefined;
    if (typeof message_id !== "string" || !uuid.test(message_id) || !directAgentIds.includes(agent) || typeof folder !== "string" || folder.length > 4096 ||
      typeof text !== "string" || !text.trim() || text.length > 4000 || text.trimStart().startsWith("/") ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || model !== undefined && (typeof model !== "string" || !model) ||
      customized && agent !== "codex" || effort !== undefined && (typeof effort !== "string" || !effort) ||
      speed !== undefined && speed !== "fast" && speed !== "standard") throw new Error("新会话的要求没写对");
    // 没调档位时保持原编号的指纹，更新前的请求仍能查回原会话。
    const hash = createHash("sha256").update(JSON.stringify([agent, folder, text, model, ...(customized ? [effort, speed] : [])])).digest("hex");
    const running = opening.get(message_id), previous = byMessage.get(message_id);
    const before = running ?? previous;
    if (before && before.hash !== hash) throw new Error("这次请求的编号已经用过，内容对不上");
    if (running) return running.result;
    if (previous) {
      if (!previous.id) throw new Error(uncertain);
      return previous;
    }
    if (existsSync(join(base, "remote", message_id + ".json"))) throw new Error("这次请求的编号已经用过");
    const result = create(input, hash);
    opening.set(message_id, { hash, result });
    try { return await result; } finally { opening.delete(message_id); }
  }

  async function approve(answer: ContinuationApprovalAnswer) {
    const row = byMessage.get(answer.message_id), prompt = row?.update.approval, p = pending.get(answer.message_id);
    const option = prompt?.options.find(item => item.id === answer.option);
    if (!row || !permitted(row.cwd) || !p?.resolveApproval || !prompt || prompt.id !== answer.approval_id || !option ||
      prompt.expires_at && Date.parse(prompt.expires_at) <= o.now()) throw new Error("这次批准已经失效");
    pending.delete(answer.message_id);
    await p.resolveApproval(prompt.id, { decision: option.kind === "deny" ? "deny" : "approve", option: option.id });
  }

  /** 同一会话可能同时有登记、原生记录、hook。只有编号和目录一致的才合在一起。 */
  function merge(hooks: Session[], fileOf: (agent: string, id: string, cwd: string) => string | undefined, days: number): DirectSession[] {
    const all = new Map<string, DirectSession>(hooks.map(one => [key(one.agent, one.id), one]));
    for (const [k, row] of registered) {
      const hook = all.get(k);
      if (!hook && Math.max(row.promptAt, row.stopAt) < o.now() - days * DAY) continue;
      if (hook && hook.cwd !== row.cwd || !permitted(row.cwd)) { all.delete(k); continue; }
      const { agent, cwd, id } = row, promptAt = Math.max(row.promptAt, hook?.promptAt ?? 0), stopAt = Math.max(row.stopAt, hook?.stopAt ?? 0);
      const file = hook?.file ?? fileOf(agent, id!, cwd);
      all.set(k, { agent, id: id!, cwd, file, promptAt, stopAt, endAt: hook?.endAt ?? 0, seenAt: Math.max(promptAt, stopAt, hook?.seenAt ?? 0), direct: row });
    }
    return [...all.values()].sort((a, b) => Math.max(b.promptAt, b.stopAt) - Math.max(a.promptAt, a.stopAt));
  }

  async function send(row: Entry, mouth: Mouth, input: ContinuationInput) {
    const at = Math.max(o.now(), row.stopAt + 1, row.promptAt + 1);
    const track = (update: ContinuationUpdate) => {
      if (update.status === "sending" || row.promptAt > at) return;
      const turns = recent.get(row) ?? [];
      let part = turns.at(-1);
      if (part?.message_id !== input.message_id) {
        if (update.status === "failed") return;
        part = { message_id: input.message_id, user: redactSensitiveText(input.text).slice(0, 4000), at };
        turns.push(part);
        if (turns.length > 30) turns.shift();
        recent.set(row, turns);
        row.promptAt = at;
      }
      if (done(update)) {
        row.stopAt = Math.max(o.now(), at + 1);
        if (update.text) part.assistant = replyTail(update.text, 16_000);
      }
      save(row);
    };
    // agy 等到整轮结束才从 send 返回。第一条已落盘的进展来了，中枢就能按编号查状态、回答审批。
    let notify!: (update: ContinuationUpdate) => void;
    const first = new Promise<ContinuationUpdate>(yes => { notify = yes; });
    const run = mouth.send(input, update => {
      track(update);
      if (update.status !== "sending") notify(update);
    }).then(update => { track(update); return update; }, error => {
      track({ message_id: input.message_id, status: "failed" });
      throw error;
    });
    return input.agent === "antigravity" ? await Promise.race([first, run]) : await run;
  }

  function fallback(row: Entry): Exchange[] {
    return [{ user: row.prompt, assistant: row.update.text, at: row.at },
      ...(recent.get(row) ?? []).map(({ user, assistant, at }) => ({ user, assistant, at }))].slice(-30);
  }
  function fill(row: Entry, turns: Exchange[]) {
    const parts = fallback(row);
    if (!turns.length) return parts;
    let after = -1;
    for (const part of parts) {
      const index = turns.findIndex((item, i) => i > after && item.at >= part.at - 5000 && item.user?.trim() === part.user?.trim());
      if (index >= 0) {
        const one = turns[index];
        if (!one.assistant && part.assistant) one.assistant = part.assistant;
        after = index;
      } else if (part.at > turns.at(-1)!.at) { turns.push(part); after = turns.length - 1; }
    }
    return turns;
  }
  return { agents, start, approve, merge, send, fallback, fill, get: (id: string) => byMessage.get(id),
    // 只在有人看这轮时读内存。首句和续聊都用原生轮次核对，禁止目录立即停止预览。
    preview(id: string, update: ContinuationUpdate) {
      const row = registered.get(key("claude", id));
      if (!row || update.status !== "running" || !update.turn_id ||
          (recent.get(row)?.at(-1)?.message_id ?? row.update.message_id) !== update.message_id || !permitted(row.cwd)) return update;
      const text = o.providers().claude?.nativePreview?.(id, update.turn_id);
      return text ? { ...update, text: replyTail(text, 16_000) } : update;
    },
    reserved: (id: string) => byMessage.has(id) || opening.has(id),
    status(id: string): ContinuationUpdate | undefined {
      const row = byMessage.get(id);
      if (!row) return;
      return !row.id || permitted(row.cwd) ? row.update : { message_id: id, status: "failed", reason: "原项目目录不可用，或者没有权限" };
    } };
}
