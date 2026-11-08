import { createHash } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ExecutorProvider, ProviderEvent, SessionMessageInput } from "../providers/types.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { codexSessionRoots, safeCodexRolloutPath } from "../providers/codex/rolloutRecoveryPaths.ts";
import type { ContinuationCapability, ContinuationInput, ContinuationUpdate, SessionContinuationExecutor, SessionTarget } from "./sessionContinuationTypes.ts";

export type ExternalSessionProvider = ExecutorProvider & {
  inspectExternalSession?(target: SessionTarget): Promise<ContinuationCapability>;
  sendExternalSessionMessage?(input: SessionMessageInput): Promise<unknown>;
};
type Options = {
  providers: () => Partial<Record<string, ExternalSessionProvider>>;
  resolveAllowedPath: (path: string) => Promise<string>;
  stateDir: string;
  pathFailureReason?: string;
  verifyCodex?: (target: SessionTarget, detail: Record<string, unknown>, home?: string) => Promise<boolean>;
};

/** Durable admission before any input, and one writer per native session on this machine. */
export class NativeSessionContinuationExecutor implements SessionContinuationExecutor {
  private readonly active = new Set<string>();
  private readonly admitted = new Map<string, string>();
  constructor(private readonly options: Options) {}

  async status(messageId: string): Promise<ContinuationUpdate | null> {
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) return null;
    const saved = await readFile(join(this.options.stateDir, `${messageId}.json`), "utf8").then(JSON.parse).catch(() => null);
    if (!saved?.update) return null;
    if (!this.admitted.has(messageId) && !["completed", "failed"].includes(saved.update.status)) return { message_id: messageId, status: "failed", reason: "执行器已重启，投递结果未知，请查看会话；不会自动重发" };
    return saved.update;
  }

  async inspect(target: SessionTarget, reserved = false): Promise<ContinuationCapability> {
    try {
      await this.validate(target);
      if (!reserved && this.active.has(`${target.agent}:${target.session_id}`)) return { can_reply: false, reason: "上一条消息仍在处理" };
      const provider = this.options.providers()[target.agent];
      if (!provider?.sendSessionMessage || !provider.readSession) return { can_reply: false, reason: "此机器的 agent 未就绪" };
      const runtime = provider.runtimeStatus?.();
      if (runtime?.ready === false) return { can_reply: false, reason: target.agent === "claude" ? "此机器未安装 herdr 0.9.5+ 或 Claude 未就绪" : "此机器的 Codex 未就绪" };
      const detail = await provider.readSession(target.session_id, { includeTurns: false });
      if (typeof detail.cwd !== "string" || await realpath(detail.cwd) !== await realpath(target.cwd)) throw new Error("原生会话目录与上报记录不符");
      if (target.agent === "claude") {
        if (!provider.inspectExternalSession || !provider.sendExternalSessionMessage) return { can_reply: false, reason: "此机器未安装 herdr 0.9.5+ 或需要升级玄武" };
        return await provider.inspectExternalSession(target);
      }
      const busy = detail.isRunning === true || await (this.options.verifyCodex ?? verifyNativeCodex)(target, detail, (provider as { codexCredentialHome?: string }).codexCredentialHome);
      return { can_reply: true, delivery: "resume", busy, ...(busy ? { reason: "电脑上正在运行，结束后自动发送" } : {}) };
    } catch (error) {
      return { can_reply: false, reason: error instanceof Error && ["原生会话目录与上报记录不符", "目录不在允许范围", "目录不在本机用户 HOME 允许范围", "该目录不在节点允许范围，可在节点配置 allowed roots", "无法核验原生 Codex 会话", "无法确认电脑会话空闲"].includes(error.message) ? error.message : "无法核验此机器上的原会话，请检查 agent 与目录" };
    }
  }

  async send(input: ContinuationInput, emit: (update: ContinuationUpdate) => void): Promise<ContinuationUpdate> {
    if (!/^[0-9a-f-]{36}$/i.test(input.message_id) || !input.text.trim() || input.text.length > 16_000) throw new Error("invalid continuation input");
    if (input.agent === "claude" && (input.text.trim().startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(input.text))) throw new Error("只接受普通文字，不接受终端控制字符或斜杠命令");
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const file = join(this.options.stateDir, `${input.message_id}.json`);
    const previous = this.admitted.get(input.message_id);
    if (previous) {
      if (previous !== hash) throw new Error("message id already used with different input");
      const value = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
      return value?.update ?? { message_id: input.message_id, status: "sending" };
    }
    const existing = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
    if (existing) {
      if (existing.hash !== hash) throw new Error("message id already used with different input");
      if (!this.admitted.has(input.message_id) && !["completed", "failed"].includes(existing.update.status)) {
        return { message_id: input.message_id, status: "failed", reason: "执行器已重启，投递结果未知，请查看会话；不会自动重发" };
      }
      return existing.update;
    }
    const key = `${input.agent}:${input.session_id}`;
    if (this.admitted.get(input.message_id) === hash) return { message_id: input.message_id, status: "sending" };
    if (this.active.has(key)) throw new Error("上一条消息仍在处理");
    this.active.add(key);
    this.admitted.set(input.message_id, hash);
    let latest: ContinuationUpdate | undefined;
    let awaitingApproval = false;
    const write = async (update: ContinuationUpdate) => {
      await mkdir(this.options.stateDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify({ hash, update }), { mode: 0o600 });
      await rename(tmp, file);
      emit(update);
    };
    // Writes and events are serialized, including synchronous provider callbacks.
    let updates = Promise.resolve();
    let finished = false;
    let reply = "";
    const publish = (value: Omit<ContinuationUpdate, "message_id">) => {
      if (finished) return;
      if (value.status === "completed" || value.status === "failed") finished = true;
      const update = { ...value, message_id: input.message_id };
      if (JSON.stringify(latest) === JSON.stringify(update)) return;
      latest = update;
      updates = updates.then(() => write(update)).finally(() => {
        if (finished && ["completed", "failed"].includes(value.status)) this.active.delete(key);
      });
      void updates.catch(() => {});
    };
    let possibleInput = false;
    try {
      await this.validate(input);
      const provider = this.options.providers()[input.agent];
      if (!provider?.readSession || !provider.sendSessionMessage) throw new Error("agent 未就绪");
      // Recheck after reserving, before the first possible input.
      const capability = await this.inspect(input, true);
      if (!capability.can_reply) throw new Error(capability.reason || "此机器的 agent 未就绪");
      if (capability.busy) {
        this.active.delete(key); this.admitted.delete(input.message_id);
        return { message_id: input.message_id, status: "sending", reason: "电脑上正在运行，结束后自动发送" };
      }
      await write({ message_id: input.message_id, status: "sending" });
      const onEvent = (event: ProviderEvent) => {
        if (event.session?.sessionId && event.session.sessionId !== input.session_id) return;
        if (event.type === "text" && event.text) reply = (reply + event.text).slice(-16_000);
        if (event.runEvent?.kind === "approval_requested" || event.raw?.method === "approval/requested" || event.raw?.method === "herdr/permission_request") { awaitingApproval = true; publish({ status: "waiting_approval", reason: "待电脑授权", turn_id: event.session?.turnId }); }
        if (event.runEvent?.kind === "approval_resolved" || event.raw?.method === "approval/resolved") { awaitingApproval = false; publish({ status: "running", turn_id: event.session?.turnId }); }
        if (event.type === "error") publish({ status: "failed", reason: "续聊失败，请在电脑上查看会话", turn_id: event.session?.turnId });
        else if (event.type === "done" || event.runEvent?.terminal) publish({ status: "completed", text: redactSensitiveText(reply).slice(-16_000), turn_id: event.session?.turnId });
      };
      const send = input.agent === "claude" ? provider.sendExternalSessionMessage!.bind(provider) : provider.sendSessionMessage.bind(provider);
      possibleInput = true;
      const result = await send({ sessionId: input.session_id, cwd: input.cwd, prompt: input.text, onEvent }) as { turn_id?: string };
      const accepted: ContinuationUpdate = { message_id: input.message_id, status: awaitingApproval ? "waiting_approval" : "running", turn_id: result?.turn_id, ...(awaitingApproval ? { reason: "待电脑授权" } : {}) };
      if (!awaitingApproval) { publish({ status: "delivered", turn_id: result?.turn_id }); publish({ status: "running", turn_id: result?.turn_id }); }
      return accepted;
    } catch (error) {
      // Never retry writes whose transport outcome is unknown.
      const update: ContinuationUpdate = { message_id: input.message_id, status: "failed", reason: possibleInput ? "续聊未确认送达，请查看电脑会话；不会自动重发" : error instanceof Error ? error.message : "续聊未发送，请检查电脑连接" };
      publish(update);
      await updates;
      this.active.delete(key);
      return update;
    }
  }

  private async validate(target: SessionTarget) {
    if (!["claude", "codex"].includes(target.agent) || !/^[0-9a-f-]{36}$/i.test(target.session_id) || !isAbsolute(target.cwd)) throw new Error("invalid native session");
    const allowed = await this.options.resolveAllowedPath(target.cwd).catch(error => { throw new Error(this.options.pathFailureReason || (error instanceof Error ? error.message : "目录不在允许范围")); });
    if (allowed !== await realpath(target.cwd)) throw new Error("目录不在允许范围");
  }
}

export async function resolveContinuationPath(path: string, roots: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error("目录不在允许范围");
  const actual = await realpath(path);
  for (const root of roots) {
    const base = await realpath(root).catch(() => "");
    if (!base) continue;
    const rel = relative(base, actual);
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) return actual;
  }
  throw new Error("目录不在允许范围");
}

/** Read bounded native metadata/tail; protocol status alone misses another app-server. */
export async function verifyNativeCodex(target: SessionTarget, detail: Record<string, unknown>, home?: string): Promise<boolean> {
  const path = typeof detail.path === "string" ? await realpath(detail.path) : "";
  const roots = await Promise.all(codexSessionRoots(home).map(root => realpath(root).catch(() => root)));
  if (!path || !safeCodexRolloutPath(path, roots)) throw new Error("无法核验原生 Codex 会话");
  const file = await open(path, "r");
  try {
    const before = await file.stat();
    const head = Buffer.alloc(Math.min(before.size, 32_768));
    await file.read(head, 0, head.length, 0);
    const meta = JSON.parse(head.toString().split("\n")[0]!).payload;
    if (meta?.id !== target.session_id || await realpath(meta.cwd) !== await realpath(target.cwd)) throw new Error("无法核验原生 Codex 会话");
    const tail = Buffer.alloc(Math.min(before.size, 256 * 1024));
    const offset = before.size - tail.length;
    await file.read(tail, 0, tail.length, offset);
    const rows = tail.toString().split("\n").slice(offset > 0 ? 1 : 0);
    let active: boolean | undefined;
    for (const line of rows) {
      try {
        const row = JSON.parse(line);
        if (row.type !== "event_msg") continue;
        if (row.payload?.type === "task_started") active = true;
        if (["task_complete", "turn_aborted"].includes(row.payload?.type)) active = false;
      } catch { /* bounded tail may contain an incomplete final line */ }
    }
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || Date.now() - after.mtimeMs < 2_000) return true;
    if (active === undefined) throw new Error("无法确认电脑会话空闲");
    return active;
  } finally { await file.close(); }
}
