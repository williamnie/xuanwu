import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildClaudeRuntimeConfig, buildCodexRuntimeConfig } from "../../config/envSources.ts";
import { CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter } from "../../providers/claude/executionPolicy.ts";
import { claudeFactory } from "../../providers/claude/factory.ts";
import { CODEX_EXECUTION_POLICY_CAPABILITIES, codexExecutionPolicyAdapter } from "../../providers/codex/executionPolicy.ts";
import { codexFactory } from "../../providers/codex/factory.ts";
import { reconcileStaleCodexProcessOwnership } from "../../providers/codex/processLifecycle.ts";
import { resolveExecutionPolicy } from "../../providers/core/policyResolution.ts";
import { createProviderRegistry } from "../../providers/core/registry.ts";
import { asProviderId, type ExecutorProvider, type ProviderEvent, type ProviderRunInput, type SessionRef } from "../../providers/types.ts";
import type { Coder, Mode } from "./code.ts";

interface Picked { model?: string; effort?: string }
export interface CoderSettings { /** 没点名时先用谁。 */ prefer?: string; codex?: Picked; claude?: Picked }

const ALL = [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }] as const;
const HOURS_2 = 2 * 3_600_000;
const wait = (ms: number) => new Promise<void>(yes => { setTimeout(yes, ms).unref?.(); });

/**
 * 线上玄武一直在用、测过的那套执行层，原样拿来：Codex 是常驻的 app-server，走 RPC；Claude 是 herdr 里的真终端，主人能进去看、接着打字。
 * 台账放在自己的目录，跟线上玄武共用一个 herdr 会话也不会认错对方的终端。
 */
export async function openCoders(options: { dir: string; settings(): CoderSettings }): Promise<{ list(): Coder[]; stop(): Promise<void> }> {
  const { dir, settings } = options;
  mkdirSync(dir, { recursive: true });
  const ownershipFile = join(dir, "codex-process.json");
  await reconcileStaleCodexProcessOwnership(ownershipFile);
  const titles = new Map<number, string>();
  const registry = createProviderRegistry();
  registry.registerFactory(codexFactory({ ownershipFile, generateTitle: async ({ issueId }) => titles.get(issueId ?? 0) ?? null }));
  registry.registerFactory(claudeFactory({ stateDir: dir }));
  const env = { XUANWU_SEARCH_KEY: "" }; // 玄武自己的密钥不给它
  const [codex, claude] = [buildCodexRuntimeConfig({}), buildClaudeRuntimeConfig({ claudeMode: "herdr", claudeTimeoutMs: String(HOURS_2) })];
  await registry.startConfigured({ codex: { ...codex, env: { ...codex.env, ...env } }, claude: { ...claude, env: { ...claude.env, ...env } } });
  return {
    list() {
      const { prefer } = settings();
      return ALL.filter(({ id }) => Bun.which(id)).map(({ id, name }): Coder => {
        const { instance, failure, runtimeStatus } = registry.describe(asProviderId(id));
        const status = instance?.runtimeStatus?.() ?? runtimeStatus;
        const why = !instance || status?.ready === false ? status?.reason ?? failure?.message ?? "没起来" : undefined;
        if (!instance) return { id, name, problem: () => why, run: () => { throw new Error(why); } };
        return { ...coderOf(instance, () => settings()[id] ?? {}, titles), problem: () => why };
      }).sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer));
    },
    stop: () => registry.stopAll(),
  };
}

function policyOf(id: string, mode: Mode, cwd: string, job: string, version: string) {
  const codex = id === "codex";
  return resolveExecutionPolicy({ contract: "xw.execution-policy.v1", access: mode === "look" ? "read-only" : "unrestricted-host", approval: "unattended" },
    { cwd, invocationRef: `core:${job}`, projectId: "", providerId: asProviderId(id), providerVersion: version, source: "local-user", transport: codex ? "rpc" : "herdr" },
    codex ? CODEX_EXECUTION_POLICY_CAPABILITIES : CLAUDE_EXECUTION_POLICY_CAPABILITIES, codex ? codexExecutionPolicyAdapter : claudeExecutionPolicyAdapter);
}
/** 主人在这个目录里点过 Claude 的“信任”没有。每个仓库单独记。没点过的，它会停在那一步等人，只能主人自己点。 */
function trusted(cwd: string): boolean {
  try {
    const { projects = {} } = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json"), "utf8")) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> };
    for (let at = cwd; ; at = dirname(at)) { if (projects[at]?.hasTrustDialogAccepted) return true; if (existsSync(join(at, ".git")) || dirname(at) === at) return false; }
  } catch { return true; }
}
/** 终端不认的控制字符去掉；斜杠开头的会被当成命令。 */
const clean = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").replace(/^\s*\//, "（）/");
function payload(event: ProviderEvent): Record<string, any> {
  const { payload } = event.raw ?? {};
  try { return typeof payload === "string" ? JSON.parse(payload) ?? {} : payload ?? {}; } catch { return {}; }
}

/** 老执行层的一家，换成派活要的样子。 */
export function coderOf(provider: ExecutorProvider, picked: () => Picked, titles = new Map<number, string>()): Coder {
  const id = String(provider.id);
  return { id, name: ALL.find(one => one.id === id)?.name ?? id, run({ job, title, cwd, mode, prompt, whole, thread, step }) {
    let session: SessionRef | undefined, over = false;
    let begun!: () => void, good!: () => void, bad!: (error: Error) => void;
    const started = new Promise<void>(yes => { begun = yes; });
    const ended = new Promise<void>((yes, no) => { good = yes; bad = no; });
    ended.catch(() => undefined);
    const know = (ref?: SessionRef) => {
      if (!ref?.sessionId) return;
      if (ref.sessionId !== session?.sessionId) step({ thread: ref.sessionId });
      session = { ...session, ...ref, turnId: ref.turnId ?? session?.turnId };
      if (session.turnId) begun();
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
    const finish = (error?: string) => {
      if (over) return;
      over = true;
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
    const onEvent = (event: ProviderEvent) => {
      if (over) return;
      know(event.session);
      count(event);
      const { method = "" } = event.raw ?? {}, { item } = payload(event) as { item?: Record<string, any> };
      const completed = method === "item/completed";
      if (completed && item?.type === "agentMessage" && item.text) step({ said: String(item.text) });
      if (event.type === "text" && method === "herdr/text" && event.text) step({ said: event.text });
      if (item?.type === "commandExecution" && item.command) {
        if (!completed || id === "claude") step({ command: String(item.command) });
        if (completed) step({ ran: { command: String(item.command), code: item.exitCode ?? null } });
      }
      if (event.type === "error" && event.runEvent?.retryable && provider.readSession) return void follow();
      if (event.type === "error" || event.runEvent?.terminal) finish(event.type !== "error" && event.runEvent?.outcome === "succeeded" ? undefined : event.error || event.status || "没说原因");
    };
    const go = async () => {
      const { model, effort } = picked(), issueId = Number(job.replace(/\D/g, ""));
      if (title) titles.set(issueId, title);
      const input: ProviderRunInput = { issueId, projectId: "xuanwu-core", cwd, prompt: clean(prompt), model, reasoningEffort: effort, onEvent, policy: policyOf(id, mode, cwd, job, provider.runtimeStatus?.().version ?? "") };
      know((await (thread ? provider.recover!({ ...input, session: { provider: provider.id, sessionId: thread }, freshSessionPrompt: clean(whole) }) : provider.run(input))).session);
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
