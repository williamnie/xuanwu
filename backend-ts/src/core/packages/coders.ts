import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildAntigravityRuntimeConfig, buildClaudeRuntimeConfig, buildCodexRuntimeConfig, buildPiRuntimeConfig, buildQoderRuntimeConfig } from "../../config/envSources.ts";
import { ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, antigravityExecutionPolicyAdapter } from "../../providers/antigravity/executionPolicy.ts";
import { antigravityFactory } from "../../providers/antigravity/factory.ts";
import { CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter } from "../../providers/claude/executionPolicy.ts";
import { claudeFactory } from "../../providers/claude/factory.ts";
import { CODEX_EXECUTION_POLICY_CAPABILITIES, codexExecutionPolicyAdapter } from "../../providers/codex/executionPolicy.ts";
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
import type { Coder, MakeTitle, Mode } from "./code.ts";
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
export async function openCoders(options: { dir: string; settings(): CoderSettings }): Promise<{ list(): Coder[]; /** 起来了的那几家，往主人自己的会话里送话用。 */ speakers(): Partial<Record<string, ExternalSessionProvider>>; stop(): Promise<void> }> {
  const { dir, settings } = options;
  mkdirSync(dir, { recursive: true });
  const ownershipFile = join(dir, "codex-process.json");
  await reconcileStaleCodexProcessOwnership(ownershipFile);
  const titles = threadTitles();
  const registry = createProviderRegistry();
  registry.registerFactory(codexFactory({ ownershipFile, generateTitle: titles.generate }));
  registry.registerFactory(claudeFactory({ stateDir: dir }));
  registry.registerFactory(antigravityFactory());
  registry.registerFactory(piFactory());
  registry.registerFactory(qoderFactory());
  const at = (bin: string) => installed(bin) ?? undefined;
  const configs = { codex: buildCodexRuntimeConfig({}), claude: buildClaudeRuntimeConfig({ claudeMode: "herdr", claudeTimeoutMs: String(HOURS_2) }), antigravity: buildAntigravityRuntimeConfig({ antigravityCommand: at("agy") }), "pi-coding-agent": buildPiRuntimeConfig({ piCommand: at("pi") }), qoder: buildQoderRuntimeConfig({ qoderCommand: at("qodercli") }) };
  // 没装的不去碰；玄武自己的密钥不给它们。
  await registry.startConfigured(Object.fromEntries(Object.entries(configs).map(([id, config]) => [id, { ...config, enabled: !!installed(OLD.find(one => one.provider === id)!.bin), env: { ...config.env, PATH: ownPath(), XUANWU_SEARCH_KEY: "" } }])));
  const { problem, rpc } = herdr();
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
        const why = !instance || status?.ready === false ? status?.reason ?? failure?.message ?? "没起来" : undefined;
        if (!instance) return { id, name, problem: () => why, run: () => { throw new Error(why); } };
        return { ...coderOf(instance, () => pickedOf(settings(), id), titles), problem: () => why };
      });
      const more = others.map(([id, { name, args = [] }]): Coder => ({ ...terminalCoder({ id, name, dir, rpc, args: () => pickedOf(settings(), id).args ?? args }), problem }));
      return [...old, ...more].sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer));
    },
    speakers: () => registry.readyProviders(),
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
  return { id: known.id, name: known.name, looks: !("looks" in known), run({ job, title, cwd, mode, prompt, whole, thread, step, ...asked }) {
    let session: SessionRef | undefined, over = false;
    let begun!: () => void, good!: () => void, bad!: (error: Error) => void;
    const started = new Promise<void>(yes => { begun = yes; });
    const ended = new Promise<void>((yes, no) => { good = yes; bad = no; });
    ended.catch(() => undefined);
    const know = (ref?: SessionRef) => {
      if (!ref?.sessionId) return;
      if (ref.sessionId !== session?.sessionId) step({ thread: ref.sessionId });
      session = { ...session, ...ref, turnId: ref.turnId ?? session?.turnId };
      if (session.turnId || id === "pi-coding-agent") begun(); // Pi 没有轮次编号，有对话就能打断
    };
    /** 用量是整段对话的总数，减掉这次开头之前的。 */
    let first: number[] | undefined, latest: number[] | undefined;
    const count = (event: ProviderEvent) => {
      const usage = event.runEvent?.cost?.usage;
      if (!usage) return;
      latest = [usage.input_tokens ?? 0, usage.cached_input_tokens ?? 0, usage.output_tokens ?? 0];
      const last = payload(event).tokenUsage?.last;
      first ??= last ? [latest[0] - last.inputTokens, latest[1] - last.cachedInputTokens, latest[2] - last.outputTokens] : [0, 0, 0];
    };
    /** agy、Pi 说的话是一截一截来的，攒到一句完。 */
    let words = "";
    const sayAll = (text = "") => { const said = (text || words).trim(); words = ""; if (said) step({ said }); };
    const finish = (error?: string) => {
      if (over) return;
      over = true;
      sayAll();
      if (first && latest) { const [input, cached, output] = latest.map((value, i) => Math.max(0, value - first![i])); step({ used: { input: Math.max(0, input - cached), cached, output, calls: 1 } }); }
      error === undefined ? good() : bad(new Error(error));
    };
    /** 它说断了但会自己重连：之后的事件不再送来，改成隔一会儿看一眼，等它真的做完。 */
    const follow = async () => {
      for (;;) {
        await wait(500);
        if (over) return;
        const detail = await provider.readSession?.(session?.sessionId ?? "").catch(() => undefined);
        const turns = (detail?.turns ?? []) as Array<{ id: string; status?: string; error?: { message?: string }; items: Array<Record<string, any>> }>;
        const turn = turns.find(one => one.id === session?.turnId) ?? turns.at(-1);
        if (!turn || turn.status === "inProgress") continue;
        const said = turn.items.findLast(item => item.type === "agentMessage")?.text;
        if (said) step({ said: String(said) });
        return finish(turn.status === "completed" ? undefined : turn.error?.message ?? `停在 ${turn.status}`);
      }
    };
    let naming: string | undefined;
    const onEvent = (event: ProviderEvent) => {
      if (over) return;
      if (id === "codex" && !thread && title && !naming && event.type === "provider.session_started" && event.session?.sessionId) {
        naming = event.session.sessionId;
        titles.pending.set(naming, title);
      }
      know(event.session);
      count(event);
      const { method = "" } = event.raw ?? {}, { item } = payload(event) as { item?: Record<string, any> };
      const completed = method === "item/completed";
      if (event.type === "provider.message") words += event.text ?? "";
      if (completed && item?.type === "agentMessage") sayAll(String(item.text ?? event.text ?? ""));
      if (event.type === "text" && method === "herdr/text" && event.text) step({ said: event.text });
      if (item?.type === "commandExecution" && item.command) {
        sayAll();
        if (!completed || id !== "codex") step({ command: String(item.command) });
        if (completed) step({ ran: { command: String(item.command), code: item.exitCode ?? null } });
      }
      if (event.type === "error" && event.runEvent?.retryable && provider.readSession) return void follow();
      if (event.type === "error" || event.runEvent?.terminal) finish(event.type !== "error" && event.runEvent?.outcome === "succeeded" ? undefined : event.error || event.status || "没说原因");
    };
    const go = async () => {
      const usual = picked(), model = asked.model ?? usual.model, effort = asked.effort ?? usual.effort, issueId = asked.issueId ?? Number(job.replace(/\D/g, ""));
      const input: ProviderRunInput = { issueId, projectId: "xuanwu-core", cwd, prompt: clean(prompt), model, reasoningEffort: effort, onEvent, policy: policyOf(id, mode, cwd, job, provider.runtimeStatus?.().version ?? "") };
      if ((id === "codex" || id === "antigravity") && asked.images?.length) {
        input.images = asked.images.map(path => ({ type: "localImage", path, detail: "high" }));
      }
      try {
        know((await (thread ? provider.recover!({ ...input, session: { provider: provider.id, sessionId: thread }, freshSessionPrompt: clean(whole) }) : provider.run(input))).session);
      } finally { if (naming) titles.pending.delete(naming); }
    };
    go().catch(error => finish(`${error instanceof Error ? error.message : String(error)}${id === "claude" && !session?.turnId && !trusted(cwd) ? "\nClaude 还没在这个目录里用过，多半是停在“是否信任这个文件夹”。请主人自己在那里打开一次 Claude 点信任，再派" : ""}`));
    return { done: ended, async stop() {
      // 还没开起来的，等它一开起来就打断。
      const cut = started.then(async () => { if (over) return; await provider.interrupt?.({ session: session!, reason: "主人叫停" }); await provider.cleanTerminals?.(session!.sessionId); }).then(() => true, () => over);
      const sure = await Promise.race([cut, ended.then(() => true, () => true), wait(8000).then(() => false)]);
      return sure;
    } };
  } };
}
