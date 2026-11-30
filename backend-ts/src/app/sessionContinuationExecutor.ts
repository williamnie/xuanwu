import { nativeClaudeStop } from "../providers/claude/herdrExternalSessions.ts";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ExecutorProvider, ProviderEvent, SessionMessageInput } from "../providers/types.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { codexSessionRoots, safeCodexRolloutPath } from "../providers/codex/rolloutRecoveryPaths.ts";
import { startDesktopContinuation, desktopOwnsConversation, DesktopContinuationError } from "../providers/codex/desktopContinuationIpc.ts";
import { codexHeldReason, codexWriterHolder } from "../providers/codex/writerLockHolder.ts";
import { codexQueue, codexQueueSupported, CodexQueueError, type CodexCli } from "../providers/codex/codexQueue.ts";
import { prepareDesktopTurnMonitor, readDesktopSessionMeta, type DesktopTurnMonitor } from "../providers/codex/desktopContinuationMonitor.ts";
import { CodexThreadLifecycleError } from "../providers/codex/threadLifecycle.ts";
import type { ContinuationCapability, ContinuationInput, ContinuationUpdate, SessionContinuationExecutor, SessionTarget } from "./sessionContinuationTypes.ts";

export type ExternalSessionProvider = ExecutorProvider & {
  codexCredentialHome?: string;
  codexCli?: CodexCli;
  inspectExternalSession?(target: SessionTarget): Promise<ContinuationCapability>;
  sendExternalSessionMessage?(input: SessionMessageInput): Promise<unknown>;
};
type Options = {
  providers: () => Partial<Record<string, ExternalSessionProvider>>;
  resolveAllowedPath: (path: string) => Promise<string>;
  stateDir: string;
  pathFailureReason?: string;
  verifyCodex?: (target: SessionTarget, detail: Record<string, unknown>, home?: string) => Promise<boolean>;
  startDesktop?: typeof startDesktopContinuation;
  writerHolder?: typeof codexWriterHolder;
  desktopOwns?: typeof desktopOwnsConversation;
  queue?: typeof codexQueue;
  queueSupported?: typeof codexQueueSupported;
  queueClaimMs?: number;
};

const QUEUE_CLAIM_MS = 10 * 60_000;
const QUEUE_UNCLAIMED = "已排进会话队列，但 10 分钟内电脑上的 Codex App 没开始跑。请到电脑上的原会话查看；玄武不会自动重发。";

class BusyBeforeInput extends Error {}

const WRITER_LOCK_HINT_MS = 30 * 60_000;

export function codexWriterLockedReason(sessionId: string) {
  return `未发送：这段会话正被电脑上的 Codex（App 或另一个终端）打开着，玄武没法同时写入。先在电脑上关掉它（或在那边直接接着说），再回来重发；也可以在终端运行：codex resume ${sessionId}`;
}

function failureReason(error: unknown, possibleInput: boolean, sessionId: string) {
  if (error instanceof DesktopContinuationError || error instanceof CodexQueueError) return error.message;
  if (error instanceof CodexThreadLifecycleError && error.detail.method === "thread/resume") {
    if (/active writer|thread-store conflict/i.test(error.detail.message)) return codexWriterLockedReason(sessionId);
    return `未发送：Codex 无法恢复原会话。请在电脑上确认这段会话可以打开，再回来重新发送；也可以在终端运行：codex resume ${sessionId}`;
  }
  if (possibleInput) return "续聊未确认送达。请先到电脑查看原会话，确认没有这条消息后再重新发送。";
  return error instanceof Error ? error.message : "未发送：无法连接执行器。请确认电脑上的玄武在线，再重试。";
}

function nativeExecutionFailure(agent: string, event: ProviderEvent) {
  const cause = event.error || event.text || "";
  if (/rate.?limit|quota|usage.?limit/i.test(cause)) return "本轮未完成：模型用量已达上限。请到电脑查看额度恢复时间，恢复后再继续。";
  if (/unauthori[sz]ed|authentication|not logged in/i.test(cause)) return "本轮未完成：登录已失效。请在电脑重新登录，再回手机继续。";
  return `本轮执行失败：${agent} 在处理消息时出错。请在电脑上查看原会话的错误和已执行的操作，再决定是否重发。`;
}

/** Durable admission before any input, and one writer per native session on this machine. */
export class NativeSessionContinuationExecutor implements SessionContinuationExecutor {
  private readonly active = new Set<string>();
  private readonly admitted = new Map<string, string>();
  /** 上次因电脑上另有 Codex 占着而没发进去的会话：仍可重发，但先把原因和命令摆出来。 */
  private readonly writerLocked = new Map<string, number>();
  constructor(private readonly options: Options) {}

  async status(messageId: string): Promise<ContinuationUpdate | null> {
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) return null;
    const saved = await readFile(join(this.options.stateDir, `${messageId}.json`), "utf8").then(JSON.parse).catch(() => null);
    if (!saved?.update) return null;
    if (!this.admitted.has(messageId) && !["completed", "failed"].includes(saved.update.status)) return { message_id: messageId, status: "failed", reason: "执行器已重启，投递结果未知，请查看会话；不会自动重发" };
    return saved.update;
  }

  async inspect(target: SessionTarget): Promise<ContinuationCapability> {
    const { nativeCwd: _cwd, ...capability } = await this.inspectTarget(target);
    return capability;
  }

  /** viaDesktop：正经由桌面 App 投递，App 自己占着锁是正常的，不再探测写锁。 */
  private async inspectTarget(target: SessionTarget, reserved = false, viaDesktop = false): Promise<ContinuationCapability & { nativeCwd?: string }> {
    try {
      await this.validate(target);
      if (!reserved && this.active.has(`${target.agent}:${target.session_id}`)) return { can_reply: false, reason: "上一条消息仍在处理" };
      const provider = this.options.providers()[target.agent];
      if (!provider?.sendSessionMessage || !provider.readSession) return { can_reply: false, reason: "此机器的 agent 未就绪" };
      const runtime = provider.runtimeStatus?.();
      if (runtime?.ready === false) return { can_reply: false, reason: target.agent === "claude" ? "此机器未安装 herdr 0.9.5+ 或 Claude 未就绪" : "此机器的 Codex 未就绪" };
      const detail = await provider.readSession(target.session_id, { includeTurns: false });
      const mismatch = "原生会话目录与上报记录不符";
      if (typeof detail.cwd !== "string" || !isAbsolute(detail.cwd)) throw new Error(mismatch);
      const nativeCwd = await realpath(detail.cwd);
      const reported = await realpath(target.cwd);
      if (nativeCwd !== reported) {
        // Claude 的 hook 报本轮工作目录；恢复会话必须回它原本的启动目录。
        const rel = relative(nativeCwd, reported);
        if (target.agent !== "claude" || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error(mismatch);
        const evidence = await nativeClaudeStop(target.session_id);
        if (!evidence.cwd || !isAbsolute(evidence.cwd) || await realpath(evidence.cwd) !== reported) throw new Error(mismatch);
        await this.validate({ ...target, cwd: nativeCwd });
      }
      if (target.agent === "claude") {
        if (!provider.inspectExternalSession || !provider.sendExternalSessionMessage) return { can_reply: false, reason: "此机器未安装 herdr 0.9.5+ 或需要升级玄武" };
        return { ...await provider.inspectExternalSession({ ...target, cwd: nativeCwd }), nativeCwd };
      }
      const busy = detail.isRunning === true || await (this.options.verifyCodex ?? verifyNativeCodex)(target, detail, provider.codexCredentialHome);
      if (busy) return { can_reply: true, busy, reason: "电脑上正在运行，结束后自动发送" };
      if (!viaDesktop) {
        // 写锁被别的进程占着时 resume 必然失败：App 认领了就交给 App 自己续，否则不发，直接说明是谁开着。
        const holder = await (this.options.writerHolder ?? codexWriterHolder)(target.session_id, provider.codexCredentialHome);
        // App 开着时用官方 codex queue 排进去，App 自己取出来跑；旧桌面 IPC 仍兼容老版本。
        if (holder && !(holder === "app" && (await this.canQueue(provider) || await (this.options.desktopOwns ?? desktopOwnsConversation)(target.session_id, provider.codexCredentialHome)))) {
          return { can_reply: false, held_by: holder, reason: codexHeldReason(holder) };
        }
      }
      const lockedAt = this.writerLocked.get(`${target.agent}:${target.session_id}`);
      if (lockedAt && Date.now() - lockedAt < WRITER_LOCK_HINT_MS) return { can_reply: true, busy: false, reason: codexWriterLockedReason(target.session_id) };
      return { can_reply: true, busy: false };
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
      // 发现桌面 owner 可能耗时；在选定投递目标后、真正写入前重新校验。
      const admit = async (viaDesktop = false) => {
        const capability = await this.inspectTarget(input, true, viaDesktop);
        if (!capability.can_reply) throw new Error(capability.reason || "电脑上的 agent 未就绪，请打开原会话后重试");
        if (capability.busy) throw new BusyBeforeInput();
        await write({ message_id: input.message_id, status: "sending" });
        possibleInput = true;
        return capability.nativeCwd ?? input.cwd;
      };
      if (input.agent === "codex") {
        let monitor: DesktopTurnMonitor | undefined;
        const started = await (this.options.startDesktop ?? startDesktopContinuation)({
          sessionId: input.session_id, cwd: input.cwd, prompt: input.text, messageId: input.message_id, codexHome: provider.codexCredentialHome,
          beforeSend: async () => {
            const detail = await provider.readSession!(input.session_id, { includeTurns: false });
            monitor = await prepareDesktopTurnMonitor(input, detail, provider.codexCredentialHome);
            await admit(true);
          }
        });
        if (started && monitor) {
          const accepted = { message_id: input.message_id, status: "running", turn_id: started.turn_id } as const;
          publish(accepted);
          this.writerLocked.delete(key);
          void monitor.wait(started.turn_id).then(terminal => publish({ ...terminal, turn_id: started.turn_id }));
          return accepted;
        }
        if (started) throw new DesktopContinuationError("桌面已收件，但无法跟踪回复。请到电脑上的原会话查看结果。", true);
        const holder = await (this.options.writerHolder ?? codexWriterHolder)(input.session_id, provider.codexCredentialHome);
        if (holder === "app" && await this.canQueue(provider)) {
          // App 占着写锁、旧 IPC 不可用：排进会话队列，由 App 自己开这一轮，不撞锁、不打断。
          const detail = await provider.readSession(input.session_id, { includeTurns: false });
          const queueMonitor = await prepareDesktopTurnMonitor(input, detail, provider.codexCredentialHome);
          await admit(true);
          await (this.options.queue ?? codexQueue)(provider.codexCli!, { sessionId: input.session_id, text: input.text, codexHome: provider.codexCredentialHome });
          const accepted = { message_id: input.message_id, status: "delivered" } as const;
          publish({ status: "delivered" });
          this.writerLocked.delete(key);
          // 排进去但 App 一直没开跑（比如随后关了这段会话）：到点明确说，不无限停在「已送达」。
          const unclaimed = new AbortController();
          let claimed = false;
          const claimTimer = setTimeout(() => { if (!claimed) unclaimed.abort(); }, this.options.queueClaimMs ?? QUEUE_CLAIM_MS);
          void queueMonitor.waitForPrompt(input.text, { signal: unclaimed.signal, onTurn: turn_id => { claimed = true; clearTimeout(claimTimer); publish({ status: "running", turn_id }); } })
            .then(({ turn_id, ...terminal }) => {
              clearTimeout(claimTimer);
              publish(!claimed ? { status: "failed", reason: QUEUE_UNCLAIMED } : { ...terminal, ...(turn_id ? { turn_id } : {}) });
            });
          return accepted;
        }
      }
      const cwd = await admit();
      const onEvent = (event: ProviderEvent) => {
        if (event.session?.sessionId && event.session.sessionId !== input.session_id) return;
        if (event.type === "text" && event.text) reply = (reply + event.text).slice(-16_000);
        if (event.runEvent?.kind === "approval_requested" || event.raw?.method === "approval/requested" || event.raw?.method === "herdr/permission_request") { awaitingApproval = true; publish({ status: "waiting_approval", reason: "待电脑授权", turn_id: event.session?.turnId }); }
        if (event.runEvent?.kind === "approval_resolved" || event.raw?.method === "approval/resolved") { awaitingApproval = false; publish({ status: "running", turn_id: event.session?.turnId }); }
        if (event.type === "error" || event.runEvent?.terminal && ["failed", "cancelled", "interrupted"].includes(event.runEvent.outcome)) publish({ status: "failed", reason: nativeExecutionFailure(input.agent, event), turn_id: event.session?.turnId });
        else if (event.type === "done" || event.runEvent?.terminal) publish({ status: "completed", text: redactSensitiveText(reply).slice(-16_000), turn_id: event.session?.turnId });
      };
      const send = input.agent === "claude" ? provider.sendExternalSessionMessage!.bind(provider) : provider.sendSessionMessage.bind(provider);
      const result = await send({ sessionId: input.session_id, cwd, prompt: input.text, onEvent }) as { turn_id?: string };
      const accepted: ContinuationUpdate = { message_id: input.message_id, status: awaitingApproval ? "waiting_approval" : "running", turn_id: result?.turn_id, ...(awaitingApproval ? { reason: "待电脑授权" } : {}) };
      if (!awaitingApproval) { publish({ status: "delivered", turn_id: result?.turn_id }); publish({ status: "running", turn_id: result?.turn_id }); }
      this.writerLocked.delete(key);
      return accepted;
    } catch (error) {
      if (error instanceof BusyBeforeInput) {
        this.active.delete(key); this.admitted.delete(input.message_id);
        return { message_id: input.message_id, status: "sending", reason: "电脑上正在运行，结束后自动发送" };
      }
      // Never retry writes whose transport outcome is unknown.
      const update: ContinuationUpdate = { message_id: input.message_id, status: "failed", reason: failureReason(error, possibleInput, input.session_id) };
      if (input.agent === "codex" && update.reason === codexWriterLockedReason(input.session_id)) this.writerLocked.set(key, Date.now());
      publish(update);
      await updates;
      this.active.delete(key);
      return update;
    }
  }

  private canQueue(provider: ExternalSessionProvider) {
    return (this.options.queueSupported ?? codexQueueSupported)(provider.codexCli);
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
    const meta = await readDesktopSessionMeta(file, before.size);
    if (meta.id !== target.session_id || typeof meta.cwd !== "string" || await realpath(meta.cwd) !== await realpath(target.cwd)) throw new Error("无法核验原生 Codex 会话");
    const tail = Buffer.alloc(Math.min(before.size, 256 * 1024));
    const offset = before.size - tail.length;
    await file.read(tail, 0, tail.length, offset);
    const rows = tail.toString().split("\n").slice(offset > 0 ? 1 : 0);
    let active: boolean | undefined;
    for (const line of rows) {
      try {
        const row = JSON.parse(line);
        if (row.type !== "event_msg") continue;
        if (["task_started", "turn_started"].includes(row.payload?.type)) active = true;
        if (["task_complete", "turn_complete", "turn_aborted"].includes(row.payload?.type)) active = false;
      } catch { /* bounded tail may contain an incomplete final line */ }
    }
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || Date.now() - after.mtimeMs < 2_000) return true;
    if (active === undefined) throw new Error("无法确认电脑会话空闲");
    return active;
  } finally { await file.close(); }
}
