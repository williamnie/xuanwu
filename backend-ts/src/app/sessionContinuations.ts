import { latestDesktopTurn } from "./desktopTurnStore.ts";
import { resolveSessionHookDevice } from "./sessionHookDevices.ts";
import { homedir } from "node:os";
import { readLocalSettingsFile, localSettingsPath } from "../config/localSettings.ts";
import { join } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import { listProjects } from "../db/repositories/projects.ts";
import type { EventBus } from "../events/bus.ts";
import type { NodeHub } from "../nodes/hub.ts";
import type { ExecutorProvider } from "../providers/types.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { HttpError } from "../http/errors.ts";
import { NativeSessionContinuationExecutor } from "./sessionContinuationExecutor.ts";
import { resolveContinuationPath } from "./nativeSessionPaths.ts";
import { applyContinuationUpdate, continuationRow, publicContinuation, terminalContinuation, type ContinuationRow } from "./sessionContinuationStore.ts";
import { SESSION_CONTINUATION_VERSION, isContinuationUpdate, type ContinuationCapability, type ContinuationInput, type ContinuationUpdate, type SessionContinuationExecutor, type SessionTarget } from "./sessionContinuationTypes.ts";

type ExternalSessionRow = SessionTarget & { id: string; device_id: string; last_prompt_at: string; last_turn_at: string };
export type ContinuationContext = {
  database: RunnerDatabase; bus: EventBus; nodeHub?: NodeHub;
  providers?: Partial<Record<string, ExecutorProvider>>;
  providersRegistry?: { readyProviders(): Record<string, ExecutorProvider> };
  stateDir?: string;
  local?: SessionContinuationExecutor;
  pollMs?: number;
  waitTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
};
export class SessionContinuations {
  private readonly local: SessionContinuationExecutor;
  private readonly operations = new Map<string, Promise<void>>();
  constructor(private readonly context: ContinuationContext) {
    this.local = context.local ?? new NativeSessionContinuationExecutor({
      providers: () => context.providersRegistry?.readyProviders() ?? context.providers ?? {},
      stateDir: join(context.stateDir ?? ".xuanwu", "session-continuations"),
      resolveAllowedPath: async path => {
        const configured = context.stateDir ? (await readLocalSettingsFile(localSettingsPath(context.stateDir))).runner?.sessionContinuationRoots : undefined;
        return resolveLocalContinuationPath(path, configured, listProjects(context.database).filter(project => !project.node_id).map(project => project.cwd));
      }
    });
    context.nodeHub?.onAppEvent((nodeId, event) => {
      const value = event as { type?: string; update?: ContinuationUpdate };
      if (value?.type !== "session.continuation" || !isContinuationUpdate(value.update)) return;
      const row = continuationRow(context.database, value.update.message_id);
      if (row && resolveSessionHookDevice(context.database, row.device_id).owner === nodeId) this.update(value.update);
    });
  }

  async capability(key: string): Promise<ContinuationCapability> {
    const target = this.target(key);
    if (!target) return { can_reply: false, reason: "会话不存在" };
    const owner = this.owner(target);
    if (!owner) return { can_reply: false, reason: resolveSessionHookDevice(this.context.database, target.device_id).reason };
    const pending = this.context.database.sqlite.query("select 1 from external_agent_messages where session_key=? and status not in ('completed','failed') limit 1").get(key);
    if (pending) return { can_reply: false, reason: "上一条消息仍在处理" };
    return this.inspect(target, owner);
  }

  messages(key: string) {
    return this.context.database.sqlite.query<ContinuationRow, [string]>("select * from external_agent_messages where session_key=? order by created_at desc limit 20").all(key).reverse().map(publicContinuation);
  }

  async refresh(key: string) {
    const rows = this.context.database.sqlite.query<ContinuationRow, [string]>("select * from external_agent_messages where session_key=? and status not in ('completed','failed') limit 1").all(key);
    for (const row of rows) {
      // Admission may still be waiting for the current Claude Stop; no write happened yet.
      if (this.operations.has(row.id) && row.status === "sending") continue;
      const owner = resolveSessionHookDevice(this.context.database, row.device_id).owner;
      try {
        const update = owner === "local" ? await this.local.status?.(row.id) : owner && this.context.nodeHub?.isOnline(owner)
          ? (await this.context.nodeHub.request(owner, "sessions.status", { version: SESSION_CONTINUATION_VERSION, message_id: row.id }, 3000) as { update?: ContinuationUpdate }).update : null;
        if (update?.message_id === row.id) this.update(update);
      } catch { /* Keep last known state; an unknown outcome is never resent. */ }
    }
  }

  async send(key: string, text: string, clientMessageId: string) {
    const db = this.context.database;
    const previous = db.sqlite.query<ContinuationRow, [string, string]>("select * from external_agent_messages where session_key=? and client_message_id=?").get(key, clientMessageId);
    const clean = redactSensitiveText(text.trim()).slice(0, 4000);
    if (previous) {
      if (previous.text !== clean) throw new HttpError(409, "这条消息编号已被使用");
      return publicContinuation(previous);
    }
    const target = this.target(key);
    if (!target) throw new HttpError(404, "会话不存在");
    if (target.agent === "claude" && (text.trim().startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(text))) throw new HttpError(400, "只接受普通文字，请到电脑终端使用斜杠命令");
    const owner = this.owner(target);
    if (!owner) throw new HttpError(409, resolveSessionHookDevice(db, target.device_id).reason);
    const capability = await this.capability(key);
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    if (!capability.can_reply && capability.held_by) {
      // 电脑上有人开着这段会话：不发、不另开任务，把这句话和原因留成一条「没发」的记录，会话页和卡片上能看到、能复制。
      db.transaction(() => {
        db.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,reason,created_at,updated_at) values(?,?,?,?,?,?,'failed',?,?,?)", [id, key, clientMessageId, target.device_id, target.cwd, clean, redactSensitiveText(capability.reason ?? "").slice(0, 200), at, at]);
      }).immediate();
      this.context.bus.publish({ type: "app.feed_changed" });
      this.context.bus.publish({ type: "agent_session.changed" });
      return publicContinuation(continuationRow(db, id)!);
    }
    if (!capability.can_reply) throw new HttpError(409, capability.reason ?? "暂时无法续聊");
    let row!: ContinuationRow;
    db.transaction(() => {
      // Recheck under the write lock after async capability lookup.
      const duplicate = db.sqlite.query<ContinuationRow, [string, string]>("select * from external_agent_messages where session_key=? and client_message_id=?").get(key, clientMessageId);
      if (duplicate) { if (duplicate.text !== clean) throw new HttpError(409, "这条消息编号已被使用"); row = duplicate; return; }
      if (db.sqlite.query("select 1 from external_agent_messages where session_key=? and status not in ('completed','failed') limit 1").get(key)) throw new HttpError(409, "上一条消息仍在处理");
      db.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,reason,created_at,updated_at) values(?,?,?,?,?,?,?,?,?)", [id, key, clientMessageId, target.device_id, target.cwd, clean, capability.busy ? "电脑上正在运行，结束后自动发送" : "", at, at]);
      row = continuationRow(db, id)!;
    }).immediate();
    if (row.id === id) {
      const operation = this.dispatch(target, owner, { agent: target.agent, session_id: target.session_id, cwd: target.cwd, message_id: id, text: text.trim() });
      this.operations.set(id, operation);
      void operation.finally(() => this.operations.delete(id));
    }
    return publicContinuation(row);
  }

  private target(key: string) {
    const target = this.context.database.sqlite.query<ExternalSessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
    if (!target) return target;
    const resolved = resolveSessionHookDevice(this.context.database, target.device_id);
    return { ...target, device_id: resolved.deviceId };
  }
  private owner(target: ExternalSessionRow) {
    return resolveSessionHookDevice(this.context.database, target.device_id).owner;
  }
  private async inspect(target: SessionTarget, owner: string): Promise<ContinuationCapability> {
    if (owner === "local") return this.local.inspect(target);
    if (!this.context.nodeHub?.isOnline(owner)) return { can_reply: false, reason: "会话所在机器离线，请上线后再发" };
    try {
      const value = await this.context.nodeHub.request(owner, "sessions.inspect", { version: SESSION_CONTINUATION_VERSION, target: { agent: target.agent, session_id: target.session_id, cwd: target.cwd } }, 5000) as { version?: number; capability?: ContinuationCapability };
      if (value.version !== SESSION_CONTINUATION_VERSION || typeof value.capability?.can_reply !== "boolean") return { can_reply: false, reason: "需升级节点后才能续聊" };
      return value.capability;
    } catch (error) {
      return { can_reply: false, reason: error instanceof Error && error.message.includes("unknown method") ? "需升级节点后才能续聊" : "会话所在机器暂不可达，请稍后再试" };
    }
  }
  private async dispatch(target: ExternalSessionRow, owner: string, input: ContinuationInput) {
    let possibleInput = false;
    try {
      const deadline = Date.now() + (this.context.waitTimeoutMs ?? 10 * 60_000);
      let attempt = 0;
      while (true) {
        const current = this.target(target.id);
        if (!current || current.device_id !== target.device_id || current.cwd !== target.cwd || this.owner(current) !== owner) throw new Error("会话归属已变化，请重新打开会话");
        const capability = await this.inspect(input, owner);
        // inspect 期间会话可能被另一台机器接管或换了目录：先认归属，再看是否就绪 / 忙碌。
        const after = this.target(target.id);
        if (!after || after.device_id !== target.device_id || after.cwd !== target.cwd || this.owner(after) !== owner) throw new Error("会话归属已变化，请重新打开会话");
        if (!capability.can_reply) throw new Error(capability.reason || "此机器的 agent 未就绪");
        const latest = latestDesktopTurn(this.context.database, target.id);
        const bound = latest && this.context.database.sqlite.query("select 1 from external_agent_messages where session_key=? and turn_seq=? limit 1").get(target.id, latest.seq);
        const waiting = capability.busy || target.agent === "claude" && !bound && current.last_prompt_at > current.last_turn_at;
        if (!waiting) {
          if (Date.now() >= deadline) throw new Error("等待电脑空闲超时（10 分钟），请稍后重新发送");
          possibleInput = true;
          const update = owner === "local" ? await this.local.send(input, event => this.update(event)) : await this.remoteSend(owner, input);
          if (update.status !== "sending" || update.reason !== "电脑上正在运行，结束后自动发送") { this.update(update); break; }
          // The target rechecked busy before writing; this receipt means no input occurred.
          possibleInput = false;
        }
        this.update({ message_id: input.message_id, status: "sending", reason: "电脑上正在运行，结束后自动发送" });
        if (Date.now() >= deadline) throw new Error("等待电脑空闲超时（10 分钟），请稍后重新发送");
        const delay = Math.min(this.context.pollMs ?? continuationBackoff(attempt++), Math.max(0, deadline - Date.now()));
        await (this.context.sleep ?? Bun.sleep)(delay);
      }
    } catch (error) {
      const reason = possibleInput ? "续聊未确认送达，请查看电脑会话；不会自动重发" : error instanceof Error ? error.message : "续聊未发送，请检查电脑连接";
      this.update({ message_id: input.message_id, status: "failed", reason });
    }
  }
  private async remoteSend(owner: string, input: ContinuationInput): Promise<ContinuationUpdate> {
    const response = await this.context.nodeHub!.request(owner, "sessions.send", { version: SESSION_CONTINUATION_VERSION, input }, 45_000) as { version?: number; update?: ContinuationUpdate };
    if (response.version !== SESSION_CONTINUATION_VERSION || !isContinuationUpdate(response.update) || response.update.message_id !== input.message_id) throw new Error("节点未确认投递");
    return response.update;
  }

  private update(update: ContinuationUpdate) {
    if (!isContinuationUpdate(update)) return;
    const row = continuationRow(this.context.database, update.message_id);
    if (!row || terminalContinuation(row.status)) return;
    const reason = update.reason ? redactSensitiveText(update.reason).slice(0, 200) : "";
    if (row.status === update.status && row.reason === reason && !update.text && (!update.turn_id || update.turn_id === row.native_turn_id)) return;
    applyContinuationUpdate(this.context.database, { ...update, reason: reason || undefined });
    this.context.bus.publish({ type: "app.feed_changed" });
    // 网页「待我处理」里玄武转进会话的续聊卡随状态刷新。
    this.context.bus.publish({ type: "agent_session.changed" });
  }
}

export const continuationBackoff = (attempt: number) => Math.min(3000 * 2 ** Math.min(attempt, 4), 15_000);

export async function resolveLocalContinuationPath(path: string, configured?: string[], projects: string[] = [], home = homedir()) {
  if (home === "/" || path === "/") throw new Error("目录不在本机用户 HOME 允许范围");
  await resolveContinuationPath(path, [home]).catch(() => { throw new Error("目录不在本机用户 HOME 允许范围"); });
  return resolveContinuationPath(path, configured ?? [home, ...projects]);
}
