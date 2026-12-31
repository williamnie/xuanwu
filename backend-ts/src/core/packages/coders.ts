import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildAntigravityRuntimeConfig, buildClaudeRuntimeConfig, buildCodexRuntimeConfig, buildPiRuntimeConfig, buildQoderRuntimeConfig } from "../../config/envSources.ts";
import { ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, antigravityExecutionPolicyAdapter } from "../../providers/antigravity/executionPolicy.ts";
import { AGY_PROMPT_SETTLED } from "../../providers/antigravity/events.ts";
import { antigravityFactory } from "../../providers/antigravity/factory.ts";
import { CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter } from "../../providers/claude/executionPolicy.ts";
import { claudeFactory } from "../../providers/claude/factory.ts";
import type { TurnModelUsage } from "../../providers/claude/herdrTranscriptUsage.ts";
import { CODEX_EXECUTION_POLICY_CAPABILITIES, codexExecutionPolicyAdapter } from "../../providers/codex/executionPolicy.ts";
import { codexDynamicExecObservation } from "../../providers/codex/dynamicExec.ts";
import { codexFactory } from "../../providers/codex/factory.ts";
import { reconcileStaleCodexProcessOwnership } from "../../providers/codex/processLifecycle.ts";
import { resolveExecutionPolicy } from "../../providers/core/policyResolution.ts";
import { createProviderRegistry } from "../../providers/core/registry.ts";
import { PI_EXECUTION_POLICY_CAPABILITIES, piExecutionPolicyAdapter } from "../../providers/pi/executionPolicy.ts";
import { piFactory } from "../../providers/pi/factory.ts";
import { QODER_EXECUTION_POLICY_CAPABILITIES, qoderExecutionPolicyAdapter } from "../../providers/qoder/executionPolicy.ts";
import { qoderFactory } from "../../providers/qoder/factory.ts";
import { asProviderId, type ExecutorProvider, type ProviderEvent, type ProviderRunInput, type SessionRef } from "../../providers/types.ts";
import type { ExternalSessionProvider } from "../../app/sessionContinuationExecutor.ts";
import type { CodexThreadTitleGenerator } from "../../providers/codex/threadNaming.ts";
import { agyAccount } from "./agyAccount.ts";
import type { Coder, MakeTitle, Mode, Speed } from "./code.ts";
import { inspectSession, waitingStatus } from "./codeSession.ts";
import { heldReview, queueReview } from "./queuedReview.ts";
import { quota } from "./issues/quota.ts";
import { clean, herdr, installed, KINDS, ownPath, sweeper, terminalCoder } from "./terminals.ts";

/** 普通任务 J134 和 Issue #134 可以同时跑。按新开的会话分开，启动完就释放。 */
export function threadTitles() {
  const pending = new Map<string, string | MakeTitle>();
  const generate: CodexThreadTitleGenerator = async ({ thread }, signal) => {
    const title = pending.get(thread.provider_session_id);
    return typeof title === "function" ? title(signal) : title ?? null;
  };
  return { pending, generate };
}

/** Codex 自己的叫法。不写就照它自己的设置。 */
const TIER: Record<Speed, string> = { fast: "priority", standard: "default" };
interface Picked { model?: string; effort?: string; /** 只给走 herdr 的：开它时带的参数。 */ args?: string[] }
/** prefer 是没点名时先用谁；别的键是 AI 的编号，写它用什么模型。 */
export interface CoderSettings { prefer?: string; [id: string]: Picked | string | undefined }
const pickedOf = (settings: CoderSettings, id: string): Picked => { const one = settings[id]; return one && typeof one === "object" ? one : {}; };

/** 老版本专门接过的几个。id 是主人 @ 的叫法，provider 是老版本里的编号。 */
const OLD = [
  { id: "codex", name: "Codex", bin: "codex", provider: "codex", transport: "rpc", can: CODEX_EXECUTION_POLICY_CAPABILITIES, adapter: codexExecutionPolicyAdapter },
  { id: "claude", name: "Claude", bin: "claude", provider: "claude", transport: "herdr", can: CLAUDE_EXECUTION_POLICY_CAPABILITIES, adapter: claudeExecutionPolicyAdapter },
  // 共用主人自己的 agy 设置，那种方式下老版本就管不住“只看不改”。
  { id: "agy", name: "Antigravity", bin: "agy", provider: "antigravity", transport: "acp", can: ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, adapter: antigravityExecutionPolicyAdapter, looks: false },
  { id: "pi", name: "Pi", bin: "pi", provider: "pi-coding-agent", transport: "rpc", can: PI_EXECUTION_POLICY_CAPABILITIES, adapter: piExecutionPolicyAdapter },
  { id: "qoder", name: "Qoder", bin: "qodercli", provider: "qoder", transport: "sdk", can: QODER_EXECUTION_POLICY_CAPABILITIES, adapter: qoderExecutionPolicyAdapter },
] as const;
const HOURS_2 = 2 * 3_600_000;
const wait = (ms: number) => new Promise<void>(yes => { setTimeout(yes, ms).unref?.(); });

/**
 * 线上玄武一直在用、测过的那套执行层，原样拿来：Codex 是常驻的 app-server，走 RPC；Claude 是 herdr 里的真终端，主人能进去看、接着打字；agy 走 ACP，Pi 走 RPC，Qoder 走 SDK。
 * herdr 认得的其余几个，装了就能派，见 terminals.ts。
 * 台账放在自己的目录，跟线上玄武共用一个 herdr 会话也不会认错对方的终端。
 */
export async function openCoders(options: { dir: string; settings(): CoderSettings }): Promise<{ list(): Coder[]; /** 起来了的那几家，往主人自己的会话里送话用。 */ speakers(): Partial<Record<string, ExternalSessionProvider>>; /** 刚装上新的，重新认一遍，不用重启。 */ refresh(): Promise<void>; stop(): Promise<void> }> {
  const { dir, settings } = options;
  mkdirSync(dir, { recursive: true });
  const ownershipFile = join(dir, "codex-process.json");
  await reconcileStaleCodexProcessOwnership(ownershipFile);
  const titles = threadTitles();
  const registry = createProviderRegistry();
  registry.registerFactory(codexFactory({ ownershipFile, generateTitle: titles.generate,
    developerInstructions: "专注本次任务，不操作玄武任务状态或停止本轮。需决策时在最终回复中问玄武，不用 request_user_input。" }));
  registry.registerFactory(claudeFactory({ stateDir: dir }));
  registry.registerFactory(antigravityFactory());
  registry.registerFactory(piFactory());
  registry.registerFactory(qoderFactory());
  const at = (bin: string) => installed(bin) ?? undefined;
  // 这三家的默认时限只有半小时，会先于插件把仍在跑的测试停掉。
  const configs = {
    codex: buildCodexRuntimeConfig({}),
    claude: buildClaudeRuntimeConfig({ claudeMode: "herdr", claudeTimeoutMs: HOURS_2 }),
    antigravity: buildAntigravityRuntimeConfig({ antigravityCommand: at("agy"), antigravityTimeoutMs: HOURS_2 }),
    "pi-coding-agent": buildPiRuntimeConfig({ piCommand: at("pi"), piTimeoutMs: HOURS_2 }),
    qoder: buildQoderRuntimeConfig({ qoderCommand: at("qodercli"), qoderTimeoutMs: HOURS_2 }),
  };
  // 没装的不去碰；玄武自己的密钥不给它们。
  const configured = () => Object.fromEntries(Object.entries(configs).map(([id, config]) => [id, { ...config, enabled: !!installed(OLD.find(one => one.provider === id)!.bin), env: { ...config.env, PATH: ownPath(), XUANWU_SEARCH_KEY: "" } }]));
  await registry.startConfigured(configured());
  const { problem, rpc, look } = herdr();
  const account = agyAccount();
  const sweep = sweeper(dir, rpc);
  const others = Object.entries(KINDS).filter(([id, { bin = id }]) => installed(bin));
  const timer = others.length && !problem() ? setInterval(() => void sweep().catch(() => undefined), 5 * 60_000) : undefined;
  timer?.unref();
  return {
    list() {
      const { prefer } = settings();
      const old = OLD.filter(({ bin }) => installed(bin)).map(({ id, name, provider }): Coder => {
        const { instance, failure, runtimeStatus } = registry.describe(asProviderId(provider));
        // Pi 每问一次都要起一个进程，用启动时问到的。
        const status = id === "pi" ? runtimeStatus : instance?.runtimeStatus?.() ?? runtimeStatus;
        const why = !instance || status?.ready === false ? status?.reason ?? failure?.message ?? "没起来" : id === "agy" ? account.problem() : undefined;
        if (!instance) return { id, name, problem: () => why, run: () => { throw new Error(why); } };
        return { ...coderOf(instance, () => pickedOf(settings(), id), titles), problem: () => why };
      });
      const more = others.map(([id, { name, args = [] }]): Coder => ({ ...terminalCoder({ id, name, dir, rpc, args: () => pickedOf(settings(), id).args ?? args }), problem }));
      return [...old, ...more].sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer));
    },
    speakers: () => registry.readyProviders(),
    // 在跑的不碰，只把刚装上的起起来。
    async refresh() {
      look();
      void account.look();
      await Promise.all(Object.entries(configured()).map(async ([name, config]) => { const id = asProviderId(name); if (config.enabled && !registry.describe(id).instance) await registry.setEnabled(id, true, config); }));
    },
    stop: () => { clearInterval(timer); return registry.stopAll(); },
  };
}

function policyOf(id: string, mode: Mode, cwd: string, job: string, version: string) {
  const { provider, transport, can, adapter } = OLD.find(one => one.provider === id)!;
  return resolveExecutionPolicy({ contract: "xw.execution-policy.v1", access: mode === "look" ? "read-only" : "unrestricted-host", approval: "unattended" },
    { cwd, invocationRef: `core:${job}`, projectId: "", providerId: asProviderId(provider), providerVersion: version, source: "local-user", transport }, can, adapter);
}

/** 主人在这个目录里点过 Claude 的“信任”没有。每个仓库单独记。没点过的，它会停在那一步等人，只能主人自己点。 */
function trusted(cwd: string): boolean {
  try {
    const { projects = {} } = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json"), "utf8")) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> };
    for (let at = cwd; ; at = dirname(at)) { if (projects[at]?.hasTrustDialogAccepted) return true; if (existsSync(join(at, ".git")) || dirname(at) === at) return false; }
  } catch { return true; }
}
function payload(event: ProviderEvent): Record<string, any> {
  const { payload } = event.raw ?? {};
  try { return typeof payload === "string" ? JSON.parse(payload) ?? {} : payload ?? {}; } catch { return {}; }
}

/** 老执行层的一家，换成派活要的样子。 */
export function coderOf(provider: ExecutorProvider, picked: () => Picked, titles = threadTitles()): Coder {
  const id = String(provider.id), known = OLD.find(one => one.provider === id)!;
  const canSteer = id === "codex" && provider.manifest?.id === provider.id &&
    provider.manifest.capabilities.sessions?.steerWhileRunning === true && typeof provider.sendSessionMessage === "function";
  return { id: known.id, name: known.name, steer: canSteer, looks: !("looks" in known), strictResume: id === "codex" && typeof provider.recover === "function",
    readOnly(cwd, job) {
      if (id !== "codex" || provider.runtimeStatus?.().ready === false) return false;
      try {
        const policy = policyOf(id, "look", cwd, job, provider.runtimeStatus?.().version ?? "");
        return policy.isolation === "os-sandbox" && policy.nativeSummary.sandbox === "read-only" && policy.nativeSummary.approvalPolicy === "never";
      } catch { return false; }
    },
    run({ job, title, cwd, mode, prompt, whole, thread, step, ...asked }) {
    // 独立评审只转交最终意见，兼容还没标出 phase 的旧版 Codex。
    const finalOnly = id === "codex" && !!asked.review;
    let session: SessionRef | undefined, owned: SessionRef | undefined, over = false;
    let queued: AbortController | undefined, stopping = false;
    let begun!: () => void, good!: () => void, bad!: (error: Error) => void;
    const started = new Promise<void>(yes => { begun = yes; });
    const ended = new Promise<void>((yes, no) => { good = yes; bad = no; });
    ended.catch(() => undefined);
    const know = (ref?: SessionRef) => {
      if (!ref?.sessionId) return;
      if (ref.sessionId !== session?.sessionId) step({ thread: ref.sessionId });
      session = { ...session, ...ref, turnId: ref.turnId ?? session?.turnId };
      if (session.turnId || id === "pi-coding-agent" || provider.interruptScope === "session") begun(); // Pi 没有轮次编号，有对话就能打断
    };
    let selected: string | undefined;
    // Codex 报整段会话的累计值，Claude 报本轮合计，Pi 每条回答单独报。
    let first: number[] | undefined, latest: number[] | undefined;
    /** Claude 这一轮换过模型的，每个模型各用了多少。 */
    let split: TurnModelUsage[] | undefined;
    const count = (event: ProviderEvent) => {
      const meta = event.runEvent?.metadata;
      const model = meta?.model || meta?.models;
      if (typeof model === "string" && model && model !== "codex-default") selected = model;
      const usage = event.runEvent?.cost?.usage;
      if (!usage) return;
      const cached = usage.cached_input_tokens ?? 0, output = usage.output_tokens ?? 0;
      const cacheWrite = Number(meta?.cache_write_tokens ?? 0);
      const input = usage.input_tokens ?? 0;
      if (meta?.usage_scope === "message") {
        step({ used: { input: Math.max(0, input - cached - cacheWrite), cached, cacheWrite, output, calls: 1,
          model: selected, provider: String(meta.model_provider || known.id) } });
        return;
      }
      const unsplit = usage.input_tokens == null && usage.output_tokens == null ? usage.total_tokens ?? 0 : 0;
      latest = [input, cached, output, cacheWrite, unsplit];
      try { split = typeof meta?.usage_by_model === "string" ? JSON.parse(meta.usage_by_model) as TurnModelUsage[] : undefined; } catch { split = undefined; }
      const last = payload(event).tokenUsage?.last;
      first ??= last ? [input - (last.inputTokens ?? input), cached - (last.cachedInputTokens ?? cached),
        output - (last.outputTokens ?? output), 0, unsplit ? unsplit - (last.totalTokens ?? unsplit) : 0] : [0, 0, 0, 0, 0];
    };
    const report = () => {
      if (!first || !latest) return;
      const [input, cached, output, cacheWrite, unsplit] = latest.map((value, i) => Math.max(0, value - first![i]));
      latest = undefined;
      if (split) {
        split.forEach(({ model, ...used }, i) => step({ used: { ...used, calls: i ? 0 : 1, ...(model ? { model } : {}) } }));
        split = undefined;
        return;
      }
      step({ used: { input: Math.max(0, input - cached - cacheWrite), cached, output, calls: 1,
        ...(cacheWrite ? { cacheWrite } : {}), ...(unsplit ? { unsplit } : {}), ...(selected ? { model: selected } : {}) } });
    };
    /** agy、Pi 说的话是一截一截来的，攒到一句完。 */
    let words = "";
    const sayAll = (text = "") => { const said = (text || words).trim(); words = ""; if (said) step({ said }); };
    const finish = (error?: string) => {
      if (over) return;
      over = true;
      sayAll();
      report();
      error === undefined ? good() : bad(new Error(error));
    };
    /** 它说断了但会自己重连：之后的事件不再送来，改成隔一会儿看一眼，等它真的做完。 */
    const follow = async () => {
      for (;;) {
        await wait(500);
        if (over) return;
        const result = await inspectSession(provider, session, false, finalOnly);
        if (over) return;
        if (result.status === "failed") return finish(result.problem);
        if (result.status !== "completed") continue;
        if (result.said) step({ said: result.said });
        return finish();
      }
    };
    let naming: string | undefined;
    let shells = 0, unconfirmed = false, uncleaned = false;
    const startedCommands = new Set<string>();
    // 这些工具只有调用编号，不能把屏幕上的字当作命令或退出码。
    const pendingTools = new Set<string>();
    const onEvent = (event: ProviderEvent) => {
      // 已经结束的也可能再停一次，确认停没停下的回话照收。
      if (id === "antigravity" && event.type === "interrupted") unconfirmed = (event.payload as { promptEnded?: boolean } | undefined)?.promptEnded !== true;
      if (event.raw?.method === AGY_PROMPT_SETTLED) unconfirmed = false;
      if (over) return;
      if (id === "codex" && !thread && title && !naming && event.type === "provider.session_started" && event.session?.sessionId) {
        naming = event.session.sessionId;
        titles.pending.set(naming, title);
      }
      know(event.session);
      count(event);
      const { method = "" } = event.raw ?? {}, data = payload(event);
      const raw = data.item as Record<string, any> | undefined;
      const completed = method === "item/completed";
      const item: Record<string, any> | undefined = raw && (codexDynamicExecObservation(raw) ?? raw);
      // 每个事件都算动静，包括只吐了一截的文字、命令输出、用量和心跳。
      const blocked = waitingStatus(data.status) || event.runEvent?.outcome === "waiting_approval" || event.approvalPrompt || waitingStatus(event.status)
        || method === "herdr/permission_request" || method === "approval/requested" || (event.error && quota(event.error, Date.now()));
      const resolved = method === "herdr/status" || method === "pi/auto_retry_end" || event.runEvent?.kind === "approval_resolved" || method === "approval/resolved" || event.type === "tool_result" || event.type === "provider.message";
      const changed = !!event.path || raw?.type === "fileChange" || method.startsWith("item/fileChange/") || method === "turn/diff/updated"
        || (id === "claude" && event.type === "tool" && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(event.text ?? ""));
      step({ waiting: blocked ? true : resolved ? false : undefined, changed });
      // herdr 的 Bash 开始只有工具名，完成才带命令行。
      if (id === "claude" && event.type === "tool" && event.text === "Bash") shells++;
      if (id === "claude" && event.type === "tool_result" && shells) shells--;
      if (id === "codex" && raw?.type === "dynamicToolCall" && raw.tool === "exec" && raw.id) {
        if (completed) pendingTools.delete(raw.id);
        else if (method === "item/started") pendingTools.add(raw.id);
      }
      if (id === "qoder") {
        if (Array.isArray(data.content)) for (const part of data.content) {
          if (part.type === "tool_use" && (part.name === "Bash" || part.name === "AskUserQuestion") && part.id) pendingTools.add(part.id);
          if (part.type === "tool_result" && part.tool_use_id) pendingTools.delete(part.tool_use_id);
        }
        if (event.type === "tool_result" && data.tool_use_id) pendingTools.delete(data.tool_use_id);
        if (Array.isArray(data.finished_tool_ids)) for (const ref of data.finished_tool_ids) pendingTools.delete(ref);
        if (event.type === "done" && event.text) sayAll(event.text);
      }
      if (!finalOnly && event.type === "provider.message") words += event.text ?? "";
      if (completed && item?.type === "agentMessage" && (!finalOnly || item.phase !== "commentary"))
        sayAll(String(item.text ?? event.text ?? ""));
      if (event.type === "text" && method === "herdr/text" && event.text) step({ said: event.text });
      if (item?.type === "commandExecution" && item.command) {
        sayAll();
        const key = item.id ? { commandId: String(item.id) } : {};
        const command = String(item.command), ref = key.commandId ?? command;
        if (!completed) {
          startedCommands.add(ref);
          step({ ...key, command });
        } else {
          if (!startedCommands.delete(ref) && id !== "codex") step({ ...key, command });
          step({ ...key, ran: { command, code: item.exitCode ?? null } });
        }
      }
      if (event.type === "error" && event.runEvent?.retryable && provider.readSession) return void follow();
      if (event.type === "error" || event.runEvent?.terminal) finish(event.type !== "error" && event.runEvent?.outcome === "succeeded" ? undefined : event.error || event.status || "没说原因");
    };
    const go = async () => {
      if (asked.requireExistingSession && (!thread || !provider.recover)) throw new Error("无法确认接回原来的代码会话");
      const usual = picked(), model = asked.model ?? usual.model, effort = asked.effort ?? usual.effort, issueId = asked.issueId ?? Number(job.replace(/\D/g, ""));
      selected = model;
      const input: ProviderRunInput = { issueId, projectId: "xuanwu-core", cwd, prompt: clean(prompt), model, reasoningEffort: effort, ...(id === "codex" && asked.speed ? { serviceTier: TIER[asked.speed] } : {}), onEvent, policy: policyOf(id, mode, cwd, job, provider.runtimeStatus?.().version ?? "") };
      if ((id === "codex" || id === "antigravity") && asked.images?.length) {
        input.images = asked.images.map(path => ({ type: "localImage", path, detail: "high" }));
      }
      // Codex 严格续聊由执行层在开口之前问，其他执行器在这里问。
      if (!asked.requireExistingSession || id !== "codex") await asked.beforeContinuation?.();
      try {
        owned = (await (thread ? provider.recover!({ ...input, session: { provider: provider.id, sessionId: thread },
          ...(asked.requireExistingSession ? { requireExistingSession: true, beforeContinuation: asked.beforeContinuation } : { freshSessionPrompt: clean(whole) }) }) : provider.run(input))).session;
        know(owned);
      } catch (error) {
        if (!finalOnly || !thread || mode !== "look" || !asked.requireExistingSession || session || over || stopping ||
          !heldReview(error, thread)) throw error;
        queued = new AbortController();
        const text = await queueReview(provider, thread, cwd, input.prompt!, queued.signal, asked.beforeContinuation,
          turnId => { if (!over) know({ provider: provider.id, sessionId: thread, turnId }); });
        if (!over) { sayAll(text); finish(); }
      } finally { if (naming) titles.pending.delete(naming); }
    };
    go().catch(error => finish(`${error instanceof Error ? error.message : String(error)}${id === "claude" && !session?.turnId && !trusted(cwd) ? "\nClaude 还没在这个目录里用过，多半是停在“是否信任这个文件夹”。请主人自己在那里打开一次 Claude 点信任，再派" : ""}`));
    // 使用 run/recover 返回的绑定，不拿某一条事件里的会话号猜。当前轮次不一致时由 RPC 再次拒绝。
    const address = () => {
      if (!canSteer || stopping || over || queued || asked.review || mode !== "change" || !owned?.turnId ||
          owned.provider !== provider.id || !owned.sessionId || owned.sessionId !== session?.sessionId || owned.turnId !== session.turnId ||
          thread && owned.sessionId !== thread || provider.runtimeStatus?.().ready === false) return;
      return { provider: id, sessionId: owned.sessionId, turnId: owned.turnId };
    };
    return { done: ended, steer: canSteer ? { address, async send(target, text) {
      const current = address();
      if (!current || current.turnId !== target.turnId || current.sessionId !== target.sessionId || current.provider !== target.provider) return false;
      const result = await provider.sendSessionMessage!({ mode: "steer", sessionId: current.sessionId, turnId: current.turnId, prompt: text });
      return result.provider === provider.id && result.provider_session_id === current.sessionId &&
        result.sessionId === current.sessionId && result.turn_id === current.turnId;
    } } : undefined, detach() { over = true; queued?.abort(); report(); },
      async inspect() {
        if (queued) return { status: "waiting" }; // 只由核对了原会话权限的队列监视器收尾。
        const result = await inspectSession(provider, session, true, finalOnly);
        return (shells || pendingTools.size) && result.status === "quiet" ? { status: "waiting" } : result;
      },
      async stop() {
        stopping = true;
        // 排队后只有原客户端知道是否已开工。停下本机观察，不中断对方或清理它的终端。
        if (queued) { queued.abort(); return false; }
        // 还没开起来的，等它一开起来就打断。收到结束消息也要等清理终端成功。
        const cut = Promise.race([started, ended.catch(() => {})]).then(async () => {
          if (over && !uncleaned && !unconfirmed) return true;
          if (!provider.interrupt || !session) return false;
          uncleaned = !!provider.cleanTerminals;
          if (!over || unconfirmed) await provider.interrupt({ session, reason: "玄武叫停" });
          await provider.cleanTerminals?.(session.sessionId);
          uncleaned = false;
          // ACP 的 cancel 只是发出了请求，等它确认退出。
          if (id === "antigravity" || id === "qoder") await ended.catch(() => {});
          return !unconfirmed;
        }).catch(() => false);
        return Promise.race([cut, wait(id === "antigravity" ? 20_000 : 8000).then(() => false)]);
      },
    };
  } };
}
