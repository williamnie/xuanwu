/**
 * R5.2：收件箱审议回合。分拣想出工程任务或回复草稿时，开一个 inbox_review 场景的 Pi 会话让玄武看一眼。
 *
 * - 结构照 pi/supervisor/issueSupervisorDecision.ts：Pi 会话 + 固定 JSON 输出 + 解析。
 * - source 固定为 inbox_triage_review：isTriageSource 能匹配，notify_user 和 R3 / R4 的工具都拿不到。
 * - 只有 INBOX_REVIEW_TOOL_NAMES 里的只读工具；授权用 manual 模式，只放行这些只读动作。
 * - 90 秒超时；超时、出错、输出不合格都返回 keep + failed，不抛错，分拣照常走完。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { INBOX_REVIEW_TOOL_NAMES } from "./brainToolNames.ts";
import { ACTION_TOOL_TYPES } from "../tools/actionToolTypes.ts";
import { parseStructuredAssistantOutput, structuredAssistantProviderError } from "../runtime/structuredAssistantOutput.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { inboxDeliberationPrompt, type InboxDeliberationInput } from "./inboxDeliberationPrompt.ts";

export const INBOX_REVIEW_SOURCE = "inbox_triage_review";
export const INBOX_DELIBERATION_TIMEOUT_MS = 90_000;

export type InboxVerdict = {
  verdict: "keep" | "revise" | "drop" | "already_tracked";
  reason: string;
  issue?: { title?: string; body?: string; project_id?: string; project_confidence?: number };
  draft?: string;
  existing_ref?: string;
  failed?: boolean;
};

export type InboxDeliberate = (db: RunnerDatabase, input: InboxDeliberationInput, signal?: AbortSignal) => Promise<InboxVerdict>;

const keep = (reason: string): InboxVerdict => ({ verdict: "keep", failed: true, reason: redactSensitiveText(reason).slice(0, 200) });

export const deliberateInboxDecision: InboxDeliberate = async (db, input, signal) => {
  const agent = getPiSupervisor(db);
  if (!agent || agent.enabled !== 1) return keep("supervisor unavailable");
  let runtime: Awaited<ReturnType<typeof import("../../http/pi/piRuntime.ts")["createPiRuntimeSession"]>> | undefined;
  try {
    const { createPiRuntimeSession } = await import("../../http/pi/piRuntime.ts");
    runtime = await createPiRuntimeSession(db, {
      agent,
      authorization: {
        mode: "manual",
        allowedActions: [...new Set(INBOX_REVIEW_TOOL_NAMES.flatMap((name) => ACTION_TOOL_TYPES[name] ?? []))]
      },
      conversationID: `inbox-review-${crypto.randomUUID()}`,
      promptProfile: "inbox_review",
      retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
      source: INBOX_REVIEW_SOURCE
    });
    runtime.session.setActiveToolsByName([...INBOX_REVIEW_TOOL_NAMES]);
    await promptWithTimeout(runtime.session, inboxDeliberationPrompt(input), signal);
    const providerError = structuredAssistantProviderError(runtime.session);
    if (providerError) return keep(`provider failed: ${providerError}`);
    const output = parseStructuredAssistantOutput(runtime.session, parseVerdict);
    return output.value ?? keep("invalid deliberation output");
  } catch (error) {
    return keep(error instanceof Error ? error.message : String(error));
  } finally {
    runtime?.dispose();
  }
};

async function promptWithTimeout(
  session: { abort(): Promise<void>; prompt(text: string, options: { expandPromptTemplates: boolean; source: "rpc" }): Promise<void> },
  text: string, signal?: AbortSignal
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => { void session.abort().catch(() => undefined); };
  signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`inbox deliberation timed out after ${INBOX_DELIBERATION_TIMEOUT_MS}ms`));
      void session.abort().catch(() => undefined);
    }, INBOX_DELIBERATION_TIMEOUT_MS);
  });
  try {
    await Promise.race([session.prompt(text, { expandPromptTemplates: false, source: "rpc" }), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

const VERDICTS = new Set(["keep", "revise", "drop", "already_tracked"]);

/** 解析玄武的输出；不是合法 JSON 或 verdict 不认识时返回 null。字段只做形状检查，内容校验在 applyDeliberation。 */
export function parseVerdict(raw: string): InboxVerdict | null {
  const text = cleanString(raw);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let value: Record<string, unknown>;
  try { value = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  if (!value || typeof value !== "object" || !VERDICTS.has(String(value.verdict))) return null;
  const issue = value.issue && typeof value.issue === "object" && !Array.isArray(value.issue) ? value.issue as Record<string, unknown> : undefined;
  return {
    verdict: value.verdict as InboxVerdict["verdict"],
    reason: cleanString(value.reason).slice(0, 300),
    ...(issue ? { issue: {
      title: typeof issue.title === "string" ? issue.title : undefined,
      body: typeof issue.body === "string" ? issue.body : undefined,
      project_id: typeof issue.project_id === "string" ? issue.project_id : undefined,
      project_confidence: typeof issue.project_confidence === "number" ? issue.project_confidence : undefined
    } } : {}),
    ...(typeof value.draft === "string" ? { draft: value.draft } : {}),
    ...(typeof value.existing_ref === "string" ? { existing_ref: value.existing_ref } : {})
  };
}
