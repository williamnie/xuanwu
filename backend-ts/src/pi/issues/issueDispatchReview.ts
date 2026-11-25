import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import type { PiAgent } from "../../db/repositories/pi.ts";
import type { Project } from "../../db/repositories/projects.ts";
import { readProjectIssueDependencies } from "../../domain/work/issueDependency.ts";
import { dispatchReviewFingerprint } from "../../domain/work/dispatchReview.ts";
import { ISSUE_DEVIATION_AUTHORITY_RULES } from "../../domain/work/issueExecutionAuthority.ts";
import { appLanguage } from "../../i18n/language.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { piInternalReadAuthorization, referencedIssuesForRead } from "../actions/internalReadAuthorization.ts";
import { parseStructuredAssistantOutput, structuredAssistantProviderError } from "../runtime/structuredAssistantOutput.ts";

const DISPATCH_REVIEW_TOOL_NAMES = ["issue_read", "repo_search", "repo_read_excerpt", "repo_tree", "grep", "find", "ls"];
// 只读核对正文与代码；比验收多给时间，因为要按读写方、调用链逐条查。
const DISPATCH_REVIEW_TIMEOUT_MS = 180_000;
const MAX_DEPENDENCY_BODY_CHARS = 1_500;

const DISPATCH_REVIEW_SCHEMA = Type.Object({
  verdict: Type.Union([Type.Literal("ready"), Type.Literal("hold")]),
  rationale: Type.String({ minLength: 1, maxLength: 4_000 }),
  notes: Type.Array(Type.String({ minLength: 1, maxLength: 1_000 }), { maxItems: 16 }),
  user_question: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 })),
  recommendation: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 }))
}, { additionalProperties: false });

export type PiDispatchReview = Static<typeof DISPATCH_REVIEW_SCHEMA>;
export type PiDispatchReviewRequest = { issue_id: number; fingerprint: string };
export type PiDispatchReviewResult =
  | { valid: true; review: PiDispatchReview; raw_text: string }
  | { valid: false; error: string; raw_text: string; stale?: boolean };

export async function runPiIssueDispatchReview(input: {
  agent: PiAgent;
  database: RunnerDatabase;
  project: Project;
  request: PiDispatchReviewRequest;
}): Promise<PiDispatchReviewResult> {
  const issue = getIssue(input.database, input.request.issue_id);
  if (!issue || dispatchReviewFingerprint(issue) !== input.request.fingerprint) {
    return { valid: false, error: "Issue body changed before dispatch review", raw_text: "", stale: true };
  }
  const dependencies = (readProjectIssueDependencies(input.database, issue.project_id).get(issue.id)?.direct_dependencies ?? [])
    .map((ref) => ref.issue_id ? getIssue(input.database, ref.issue_id) : null)
    .filter((dependency) => dependency !== null)
    .map((dependency) => ({
      id: dependency.id,
      title: dependency.title,
      status: dependency.status,
      description: dependency.description.slice(0, MAX_DEPENDENCY_BODY_CHARS)
    }));
  const { createPiRuntimeSession } = await import("../../http/pi/piRuntime.ts");
  const runtime = await createPiRuntimeSession(input.database, {
    agent: input.agent,
    authorization: piInternalReadAuthorization({ issueID: issue.id, projectID: input.project.id, referencedIssues: referencedIssuesForRead(input.database, issue.id), toolNames: DISPATCH_REVIEW_TOOL_NAMES }),
    conversationID: `pi-dispatch-review-${issue.id}-${input.request.fingerprint.slice(0, 12)}`,
    issueID: issue.id,
    heartbeatID: `pi-dispatch-review:${input.project.id}:${issue.id}:${input.request.fingerprint.slice(0, 12)}`,
    promptProfile: "acceptance",
    project: input.project,
    retry: { baseDelayMs: 1_000, enabled: true, maxRetries: 2, provider: { maxRetries: 0 } },
    source: "pi_issue_dispatch_review"
  });
  runtime.session.setActiveToolsByName(DISPATCH_REVIEW_TOOL_NAMES);
  try {
    await promptWithTimeout(runtime.session, dispatchReviewPrompt({
      issue: { id: issue.id, title: issue.title, description: issue.description },
      dependencies
    }, appLanguage(input.database)));
    const providerError = structuredAssistantProviderError(runtime.session);
    const output = parseStructuredAssistantOutput(runtime.session, parseDispatchReview);
    if (providerError !== "") {
      return { valid: false, error: `PI dispatch review provider failed: ${redactSensitiveText(providerError)}`, raw_text: output.raw };
    }
    if (output.value) return { valid: true, review: output.value, raw_text: output.raw };
    const fallback = parseDispatchReview(output.raw);
    return fallback
      ? { valid: true, review: fallback, raw_text: output.raw }
      : { valid: false, error: "PI dispatch review returned invalid JSON or schema", raw_text: output.raw };
  } finally {
    runtime.dispose();
  }
}

export function dispatchReviewPrompt(
  context: { issue: { id: number; title: string; description: string }; dependencies: Array<{ id: number; title: string; status: string; description: string }> },
  language: string
): string {
  return [
    "You are Xuanwu PI reviewing one queued Issue right before its first execution Run. Its dependencies are done, so the code you read is what the executor will start from.",
    "Goal: remove stops the executor would otherwise hit after it starts. Most past human waits were facts a careful reader could check before dispatch. You only read; you never edit the Issue, start work, or create Issues.",
    "Use the repository tools to check the Issue body against the target branch:",
    "- Locations: cited paths and symbols exist and are where the behavior actually lives (follow the call chain). Give the real location when it differs.",
    "- Readers and writers: for anything removed, stop-written, renamed, or migrated (table, log, field, event, API), find every current reader and writer and say which the Issue covers.",
    "- Search-style acceptance (`搜索无匹配`, `只剩一处`): predict the hits the search will return, and name the ones that are allowed to remain, such as historical migrations and their tests.",
    "- Baselines: when acceptance runs whole-suite tests, type checks, lint, or screenshot suites, note that pre-existing failures are judged against a clean baseline; name known failures you can see in touched files.",
    "- Data and contracts: keys, uniqueness, enums, wire shapes, old clients. Name any conflict rule the Issue leaves undefined.",
    "- Consistency: acceptance criteria that cannot all hold together.",
    "- Preconditions: technical facts this Issue relies on from its dependencies (for example `all readers already moved`). Verify them in the code; a done dependency proves only its own acceptance.",
    ISSUE_DEVIATION_AUTHORITY_RULES,
    "Decide with the impact test. For every gap whose conservative option changes nothing beyond the Issue's goal, decide it yourself and write it as a note: one concrete, verified sentence the executor can act on, e.g. `PI 核对：每日拦截实际在 ownerNotificationPolicy.ts 的 shouldDeliver，按此处实现；contactDelivery.ts 只拼提示语`. Notes are PI decisions and verified facts, not suggestions or restatements of the body.",
    "verdict=ready when the Issue can start, with or without notes. verdict=hold only when a gap needs a real human decision (the impact test names a real change: user-visible behavior not in the Issue, data loss or irreversible migration, scope widened into unlisted subsystems or writers, breaking existing clients without an agreed plan, cost, credentials, release, external communication, or a goal with more than one reasonable reading). For hold, write user_question for a human who did not follow the work: which Work this is by what it does, the one thing that needs deciding, in two to four plain sentences; and recommendation: one sentence with the option you would choose and why.",
    "Do not hold for things the executor can settle by reading code, for style choices, or for missing tests. Do not hold because the body says to stop on mismatch; you are resolving the mismatch now.",
    "Your read tools are narrower than the executor's. A denied or failed read on your side (another project's Issue, a session, a record) is your own limit, not a gap in the Issue: never hold for it and never ask the human to grant access or supply records. Return ready and say in notes what you could not read so the executor checks it.",
    "Return exactly one JSON object, no markdown: {\"verdict\":\"ready|hold\",\"rationale\":\"...\",\"notes\":[\"...\"],\"user_question\":\"required when hold\",\"recommendation\":\"required when hold\"}.",
    language === "zh-CN"
      ? "rationale、notes、user_question、recommendation 使用简体中文；JSON key 与 verdict 枚举保持英文。"
      : "Use English for natural-language fields; keep JSON keys and verdict values unchanged.",
    "Issue and dependency JSON:",
    formatUntrustedContent(context, "tool_output")
  ].join("\n");
}

export function parseDispatchReview(raw: string): PiDispatchReview | null {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    if (!Value.Check(DISPATCH_REVIEW_SCHEMA, parsed)) return null;
    const review = parsed as PiDispatchReview;
    if (review.verdict === "hold" && !review.user_question) return null;
    return review;
  } catch {
    return null;
  }
}

async function promptWithTimeout(
  session: { abort(): Promise<void>; prompt(prompt: string, options: { expandPromptTemplates: boolean; source: "rpc" }): Promise<void> },
  prompt: string
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Xuanwu PI dispatch review timed out after ${DISPATCH_REVIEW_TIMEOUT_MS}ms`));
      void session.abort().catch(() => undefined);
    }, DISPATCH_REVIEW_TIMEOUT_MS);
  });
  try {
    await Promise.race([session.prompt(prompt, { expandPromptTemplates: false, source: "rpc" }), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
