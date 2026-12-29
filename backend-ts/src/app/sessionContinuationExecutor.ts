import { lockedSettings, replyModels, settingsProblem, type ReplySettings } from "./sessionReplySettings.ts";
import { nativeClaudeStop } from "../providers/claude/herdrExternalSessions.ts";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ExecutorProvider, ProviderEvent, SessionCreateResult, SessionMessageInput } from "../providers/types.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { startDesktopContinuation, desktopOwnsConversation, DesktopContinuationError } from "../providers/codex/desktopContinuationIpc.ts";
import { codexHeldReason, codexWriterHolder } from "../providers/codex/writerLockHolder.ts";
import { codexQueue, codexQueueSupported, CodexQueueError, type CodexCli } from "../providers/codex/codexQueue.ts";
import { prepareDesktopTurnMonitor, type DesktopTurnMonitor } from "../providers/codex/desktopContinuationMonitor.ts";
import { CodexThreadLifecycleError } from "../providers/codex/threadLifecycle.ts";
import { verifyNativeCodex } from "./nativeSessionPaths.ts";
import { EXTERNAL_AGENTS, type ContinuationApprovalAnswer, type ContinuationCapability, type ContinuationInput, type ContinuationUpdate, type SessionContinuationExecutor, type SessionTarget } from "./sessionContinuationTypes.ts";
import { bt } from "../i18n/text.ts";

/** 首句和续聊用相同的选项。没点过 Fast 就不替原生客户端指定速度。 */
export function nativeOptions({ model, effort, speed }: ReplySettings) {
  return {
    ...(model ? { model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(speed ? { serviceTier: speed === "fast" ? "priority" : "default" } : {}),
  };
}

export type ExternalSessionProvider = ExecutorProvider & {
  nativePreview?(sessionId: string, turnId: string): string | undefined;
  createNativeSession?(input: { cwd: string; prompt: string; model?: string; reasoningEffort?: string; serviceTier?: string; onEvent: (event: ProviderEvent) => void }): Promise<SessionCreateResult>;
  codexCredentialHome?: string;
  codexCli?: CodexCli;
  inspectExternalSession?(target: SessionTarget): Promise<ContinuationCapability>;
  sendExternalSessionMessage?(input: SessionMessageInput): Promise<unknown>;
};
type Options = {
  providers: () => Partial<Record<string, ExternalSessionProvider>>;
  resolveAllowedPath: (path: string) => Promise<string>;
  stateDir: string;
  nativeChat?(target: SessionTarget): ReplySettings | undefined;
  attachmentWork?: string;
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
const QUEUE_UNCLAIMED = () => (bt("b.app.sessionContinuationExecutor.1"));

class BusyBeforeInput extends Error {}

const WRITER_LOCK_HINT_MS = 30 * 60_000;

export function codexWriterLockedReason(sessionId: string) {
  return bt("b.app.sessionContinuationExecutor.2", { sessionId });
}

function failureReason(error: unknown, possibleInput: boolean, sessionId: string) {
  if (error instanceof DesktopContinuationError || error instanceof CodexQueueError) return error.message;
  if (error instanceof CodexThreadLifecycleError && error.detail.method === "thread/resume") {
    if (/active writer|thread-store conflict/i.test(error.detail.message)) return codexWriterLockedReason(sessionId);
    return bt("b.app.sessionContinuationExecutor.3", { sessionId });
  }
  if (possibleInput) return bt("b.app.sessionContinuationExecutor.4");
  return error instanceof Error ? error.message : bt("b.app.sessionContinuationExecutor.5");
}

function nativeExecutionFailure(agent: string, event: ProviderEvent) {
  const cause = event.error || event.text || "";
  if (/rate.?limit|quota|usage.?limit/i.test(cause)) return bt("b.app.sessionContinuationExecutor.6");
  if (/unauthori[sz]ed|authentication|not logged in/i.test(cause)) return bt("b.app.sessionContinuationExecutor.7");
  return bt("b.app.sessionContinuationExecutor.8", { agent });
}

/** Durable admission before any input, and one writer per native session on this machine. */
export class NativeSessionContinuationExecutor implements SessionContinuationExecutor {
  private readonly active = new Set<string>();
  private readonly admitted = new Map<string, string>();
  /** 上次因电脑上另有 Codex 占着而没发进去的会话：仍可重发，但先把原因和命令摆出来。 */
  private readonly writerLocked = new Map<string, number>();
  /** 每条续聊眼下在等的那条授权：只认这条 id，过期、处理过或别的会话的一律不交给 agent。 */
  private readonly approvals = new Map<string, { agent: string; id: string; options: string[] }>();
  constructor(private readonly options: Options) {}

  async status(messageId: string): Promise<ContinuationUpdate | null> {
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) return null;
    const saved = await readFile(join(this.options.stateDir, `${messageId}.json`), "utf8").then(JSON.parse).catch(() => null);
    if (!saved?.update) return null;
    if (!this.admitted.has(messageId) && !["completed", "failed"].includes(saved.update.status)) return { message_id: messageId, status: "failed", reason: bt("b.app.sessionContinuationExecutor.9") };
    return saved.update;
  }

  async approve(answer: ContinuationApprovalAnswer): Promise<void> {
    const pending = this.approvals.get(answer.message_id);
    if (!pending || pending.id !== answer.approval_id || !pending.options.includes(answer.option)) throw new Error(bt("b.app.sessionContinuationExecutor.approvalGone"));
    const provider = this.options.providers()[pending.agent];
    if (!provider?.resolveApproval) throw new Error(bt("b.app.sessionContinuationExecutor.approvalGone"));
    await provider.resolveApproval(answer.approval_id, { decision: answer.option === "deny" ? "deny" : "approve", option: answer.option });
  }

  async inspect(target: SessionTarget, composer = false): Promise<ContinuationCapability> {
    const { nativeCwd: _cwd, ...capability } = await this.inspectTarget(target, false, false, composer);
    const provider = this.options.providers()[target.agent];
    if (composer && provider && capability.can_reply && !capability.busy && capability.delivery !== "live" &&
        (target.agent === "codex" || (target.agent === "claude" || target.agent === "antigravity") && capability.delivery === "resume")) {
      capability.models = await replyModels(provider, target.agent);
    }
    return capability;
  }

  /** viaDesktop：正经由桌面 App 投递，App 自己占着锁是正常的，不再探测写锁。 */
  private async inspectTarget(target: SessionTarget, reserved = false, viaDesktop = false, composer = false): Promise<ContinuationCapability & { nativeCwd?: string }> {
    try {
      await this.validate(target);
      if (!reserved && this.active.has(`${target.agent}:${target.session_id}`)) return { can_reply: false, reason: bt("b.app.sessionContinuationExecutor.10") };
      const provider = this.options.providers()[target.agent];
      if (!provider?.sendSessionMessage || !provider.readSession) return { can_reply: false, reason: bt("b.app.sessionContinuationExecutor.11") };
      const runtime = provider.runtimeStatus?.();
      if (runtime?.ready === false) return { can_reply: false, reason: target.agent === "claude" ? bt("b.app.sessionContinuationExecutor.12") : bt("b.app.sessionContinuationExecutor.13") };
      const detail = await provider.readSession(target.session_id, { includeTurns: false });
      const mismatch = bt("b.app.sessionContinuationExecutor.14");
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
        if (!provider.inspectExternalSession || !provider.sendExternalSessionMessage) return { can_reply: false, reason: bt("b.app.sessionContinuationExecutor.15") };
        return { ...await provider.inspectExternalSession({ ...target, cwd: nativeCwd }), nativeCwd };
      }
      // agy 的窗口要是开着，得送进窗口；开在普通终端里就送不了。
      if (target.agent === "antigravity" && provider.inspectExternalSession) return { ...await provider.inspectExternalSession({ ...target, cwd: nativeCwd }), nativeCwd };
      if (target.agent !== "codex") {
        // Pi / Antigravity 通过各自原生 RPC/ACP 按 sessionId 续聊，检查是否正在运行即可。
        const busy = detail.isRunning === true;
        return { can_reply: true, busy, delivery: "resume", ...(busy ? { reason: bt("b.app.sessionContinuations.busy") } : {}), nativeCwd };
      }
      const busy = detail.isRunning === true || await (this.options.verifyCodex ?? verifyNativeCodex)(target, detail, provider.codexCredentialHome);
      if (busy) return { can_reply: true, busy, reason: bt("b.app.sessionContinuations.busy") };
      if (!viaDesktop) {
        // 写锁被别的进程占着时 resume 必然失败：App 认领了就交给 App 自己续，否则不发，直接说明是谁开着。
        const holder = await (this.options.writerHolder ?? codexWriterHolder)(target.session_id, provider.codexCredentialHome);
        // App 或终端里开着时用官方 codex queue 排进去，开着的那个自己取出来跑（终端里的 2026-12-25 实测）；旧桌面 IPC 仍兼容老版本 App。
        if (holder) {
          if (this.options.nativeChat?.(target)) return { can_reply: false, held_by: holder, reason: codexHeldReason(holder) };
          const queue = await this.canQueue(provider);
          const desktop = holder === "app" && (composer || !queue) && await (this.options.desktopOwns ?? desktopOwnsConversation)(target.session_id, provider.codexCredentialHome);
          if (!queue && !desktop) return { can_reply: false, held_by: holder, reason: codexHeldReason(holder) };
          if (composer && !desktop) return { can_reply: true, busy: false, delivery: "live" };
        }
      }
      const lockedAt = this.writerLocked.get(`${target.agent}:${target.session_id}`);
      if (lockedAt && Date.now() - lockedAt < WRITER_LOCK_HINT_MS) return { can_reply: true, busy: false, reason: codexWriterLockedReason(target.session_id) };
      return { can_reply: true, busy: false };
    } catch (error) {
      return { can_reply: false, reason: error instanceof Error && [bt("b.app.sessionContinuationExecutor.14"), bt("b.app.sessionContinuationExecutor.16"), bt("b.app.sessionContinuationExecutor.17"), bt("b.app.sessionContinuationExecutor.18"), bt("b.app.sessionContinuationExecutor.19"), bt("b.app.sessionContinuationExecutor.20")].includes(error.message) ? error.message : bt("b.app.sessionContinuationExecutor.21") };
    }
  }

  async send(input: ContinuationInput, emit: (update: ContinuationUpdate) => void): Promise<ContinuationUpdate> {
    if (!/^[0-9a-f-]{36}$/i.test(input.message_id) || !input.text.trim() || input.text.length > 16_000) throw new Error("invalid continuation input");
    if (input.agent === "claude" && (input.text.trim().startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(input.text))) throw new Error(bt("b.app.sessionContinuationExecutor.22"));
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
        return { message_id: input.message_id, status: "failed", reason: bt("b.app.sessionContinuationExecutor.9") };
      }
      return existing.update;
    }
    const key = `${input.agent}:${input.session_id}`;
    if (this.admitted.get(input.message_id) === hash) return { message_id: input.message_id, status: "sending" };
    if (this.active.has(key)) throw new Error(bt("b.app.sessionContinuationExecutor.10"));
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
      if (value.status === "completed" || value.status === "failed") { finished = true; this.approvals.delete(input.message_id); }
      const update = { ...value, message_id: input.message_id };
      if (JSON.stringify(latest) === JSON.stringify(update)) return;
      latest = update;
      updates = updates.then(() => write(update)).finally(() => {
        if (finished && ["completed", "failed"].includes(value.status)) this.active.delete(key);
      });
      void updates.catch(() => {});
    };
    let possibleInput = false, live = false;
    try {
      await this.validate(input);
      const provider = this.options.providers()[input.agent];
      if (!provider?.readSession || !provider.sendSessionMessage) throw new Error(bt("b.app.sessionContinuationExecutor.23"));
      // 只接收当前节点工作目录里的上传副本，老版续聊入口不能指定本机图片路径。
      if (input.images) {
        const work = this.options.attachmentWork && await realpath(this.options.attachmentWork);
        if (!work || !Array.isArray(input.images) || input.images.length > 10) throw new Error("图片没有上传到原电脑");
        for (const path of input.images) {
          const parent = dirname(await realpath(path).catch(() => ""));
          if (parent !== work && parent !== join(work, "received")) throw new Error("没有找到上传的图片");
        }
      }
      const { settings } = input;
      // 换模型时不能把原模型的思考档和 Fast 带给新模型。单独改速度或思考则沿用其他设置。
      const direct = input.agent === "codex" ? this.options.nativeChat?.(input) : undefined;
      const effective = direct && (!settings?.model || settings.model === direct.model)
        ? { model: direct.model, effort: settings?.effort ?? direct.effort, speed: settings?.speed ?? direct.speed }
        : settings;
      if (effective && (settings || effective.effort || effective.speed)) {
        const models = await replyModels(provider, input.agent);
        const model = effective.model ?? (direct && models.find(one => one.isDefault)?.id);
        const problem = settingsProblem(input.agent, { ...effective, model }, models);
        if (problem) throw new Error(problem);
      }
      // 工作台自己开的 Codex 会话只在原执行器上接，沿用首轮的工作区和授权限制。
      const options = {
        ...(direct && { approvalPolicy: "on-request", sandbox: "workspace-write" }),
        ...nativeOptions(effective ?? {}),
      };
      // 发现桌面 owner 可能耗时；在选定投递目标后、真正写入前重新校验。
      const admit = async (viaDesktop = false) => {
        const capability = await this.inspectTarget(input, true, viaDesktop);
        if (!capability.can_reply) throw new Error(capability.reason || bt("b.app.sessionContinuationExecutor.24"));
        if (capability.busy) throw new BusyBeforeInput();
        if (settings && input.agent !== "codex" && capability.delivery !== "resume") throw new Error(lockedSettings);
        await write({ message_id: input.message_id, status: "sending" });
        possibleInput = true;
        live = capability.delivery === "live";
        return capability.nativeCwd ?? input.cwd;
      };
      if (input.agent === "codex" && !direct) {
        let monitor: DesktopTurnMonitor | undefined;
        const started = await (this.options.startDesktop ?? startDesktopContinuation)({
          sessionId: input.session_id, cwd: input.cwd, prompt: input.text, messageId: input.message_id, codexHome: provider.codexCredentialHome,
          ...options, images: input.images,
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
        if (started) throw new DesktopContinuationError(bt("b.app.sessionContinuationExecutor.25"), true);
        const holder = await (this.options.writerHolder ?? codexWriterHolder)(input.session_id, provider.codexCredentialHome);
        if (holder && await this.canQueue(provider)) {
          if (settings) throw new Error(lockedSettings);
          // 有人占着写锁、旧 IPC 不可用：排进会话队列，由开着它的那个自己开这一轮，不撞锁、不打断。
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
              publish(!claimed ? { status: "failed", reason: QUEUE_UNCLAIMED() } : { ...terminal, ...(turn_id ? { turn_id } : {}) });
            });
          return accepted;
        }
      }
      const cwd = await admit();
      const onEvent = (event: ProviderEvent) => {
        if (event.session?.sessionId && event.session.sessionId !== input.session_id) return;
        if (event.type === "text" && event.text) reply = (reply + event.text).slice(-16_000);
        // agy 一段话说完才来一条整的。
        if (input.agent === "antigravity" && event.type === "raw" && event.raw?.method === "item/completed" && event.text) reply = [reply, event.text].filter(Boolean).join("\n\n").slice(-16_000);
        if (event.runEvent?.kind === "approval_requested" || event.raw?.method === "approval/requested" || event.raw?.method === "herdr/permission_request") {
          awaitingApproval = true;
          const approval = event.approvalPrompt;
          if (approval) this.approvals.set(input.message_id, { agent: input.agent, id: approval.id, options: approval.options.map(option => option.id) });
          publish({ status: "waiting_approval", reason: bt(approval ? "b.app.sessionContinuationExecutor.waitingYou" : "b.app.sessionContinuationExecutor.26"), turn_id: event.session?.turnId, ...(approval ? { approval } : {}) });
        }
        if (event.runEvent?.kind === "approval_resolved" || event.raw?.method === "approval/resolved") { awaitingApproval = false; this.approvals.delete(input.message_id); publish({ status: "running", turn_id: event.session?.turnId }); }
        if (event.type === "error" || event.runEvent?.terminal && ["failed", "cancelled", "interrupted"].includes(event.runEvent.outcome)) publish({ status: "failed", reason: nativeExecutionFailure(input.agent, event), turn_id: event.session?.turnId });
        else if (event.type === "done" || event.runEvent?.terminal) publish({ status: "completed", text: redactSensitiveText(reply).slice(-16_000), turn_id: event.session?.turnId });
      };
      const external = input.agent === "claude" || input.agent === "antigravity" ? provider.sendExternalSessionMessage : undefined;
      const send = external ? external.bind(provider) : provider.sendSessionMessage.bind(provider);
      // Pi / Antigravity 的 sendSessionMessage 会 await 到整轮结束，先标 running 让界面即时可见。
      if (input.agent !== "claude" && input.agent !== "codex") publish({ status: "running" });
      const images = (input.agent === "codex" || input.agent === "antigravity" && !live) && input.images?.map(path => ({ type: "localImage" as const, path }));
      const result = await send({ sessionId: input.session_id, cwd, prompt: input.text, onEvent, ...options, ...(images ? { images } : {}) }) as { turn_id?: string };
      if (finished && latest) {
        await updates;
        this.writerLocked.delete(key);
        return latest;
      }
      // 送进去时已经在等授权：回执带上那条授权（latest 就是它），中心才能马上弹出来。
      const accepted: ContinuationUpdate = awaitingApproval && latest?.status === "waiting_approval" ? { ...latest, turn_id: latest.turn_id ?? result?.turn_id }
        : { message_id: input.message_id, status: awaitingApproval ? "waiting_approval" : "running", turn_id: result?.turn_id, ...(awaitingApproval ? { reason: bt("b.app.sessionContinuationExecutor.26") } : {}) };
      if (!awaitingApproval) { publish({ status: "delivered", turn_id: result?.turn_id }); publish({ status: "running", turn_id: result?.turn_id }); }
      this.writerLocked.delete(key);
      return accepted;
    } catch (error) {
      if (error instanceof BusyBeforeInput) {
        this.active.delete(key); this.admitted.delete(input.message_id);
        return { message_id: input.message_id, status: "sending", reason: bt("b.app.sessionContinuations.busy") };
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
    if (!EXTERNAL_AGENTS.includes(target.agent) || !/^[0-9a-f-]{36}$/i.test(target.session_id) || !isAbsolute(target.cwd)) throw new Error("invalid native session");
    const allowed = await this.options.resolveAllowedPath(target.cwd).catch(error => { throw new Error(this.options.pathFailureReason || (error instanceof Error ? error.message : bt("b.app.sessionContinuationExecutor.16"))); });
    if (allowed !== await realpath(target.cwd)) throw new Error(bt("b.app.sessionContinuationExecutor.16"));
  }
}
