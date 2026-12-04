import { Type, type Static } from "@sinclair/typebox";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { recordAcceptanceLedger } from "../brain/brainLedgerHooks.ts";
import { Value } from "@sinclair/typebox/value";
import type { RunnerDatabase } from "../../db/database.ts";
import type { PiAgent } from "../../db/repositories/pi.ts";
import type { Project } from "../../db/repositories/projects.ts";
import type { CompletionCard } from "../../domain/acceptance/completionCard.ts";
import { ISSUE_DEVIATION_AUTHORITY_RULES, ISSUE_EXECUTION_AUTHORITY_RULES } from "../../domain/work/issueExecutionAuthority.ts";
import { appLanguage } from "../../i18n/language.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { piInternalReadAuthorization, referencedIssuesForRead } from "../actions/internalReadAuthorization.ts";
import { withOptionalJevTool } from "../../skills/jev/policy.ts";
import { recordExecutorMemoryCitations, RUN_MEMORY_RULES } from "../memory/runMemoryContext.ts";
import {
  parseStructuredAssistantOutput,
  structuredAssistantProviderError,
  type StructuredOutputSession
} from "../runtime/structuredAssistantOutput.ts";
import { extractJson } from "../../util/json.ts";

const PI_ACCEPTANCE_DECISIONS = [
  "accept",
  "continue_same_session",
  "retry",
  "needs_user",
  "failed"
] as const;

const PI_ACCEPTANCE_DECISION_SCHEMA = Type.Object({
  decision: Type.Union(PI_ACCEPTANCE_DECISIONS.map((value) => Type.Literal(value))),
  confidence: Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
  rationale: Type.String({ minLength: 1, maxLength: 8_000 }),
  evidence_refs: Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 32 }),
  unmet_requirements: Type.Array(Type.String({ minLength: 1, maxLength: 2_000 }), { maxItems: 32 }),
  progress: Type.Object({
    made_progress: Type.Boolean(),
    evidence_refs: Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 32 }),
    summary: Type.String({ minLength: 1, maxLength: 2_000 })
  }, { additionalProperties: false }),
  human_review_kind: Type.Optional(Type.Union([
    Type.Literal("decision"),
    Type.Literal("acceptance"),
    Type.Literal("risk_acceptance")
  ])),
  follow_up_prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 8_000 })),
  // 写给人看的问题：needs_user 时直接展示给用户；rationale 只留作审计。
  user_question: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 })),
  // 写给主人看的结果：accept 时作为交付卡与完成通知正文；rationale 只留作审计。
  result_summary: Type.Optional(Type.String({ minLength: 1, maxLength: 600 }))
}, { additionalProperties: false });

export type PiAcceptanceDecision = Static<typeof PI_ACCEPTANCE_DECISION_SCHEMA>;

export type PiAcceptanceRuntimeResult =
  | {
    decision: PiAcceptanceDecision;
    raw_text: string;
    valid: true;
  }
  | {
    error: string;
    raw_text: string;
    valid: false;
  };

const ACCEPTANCE_TOOL_NAMES = [
  "issue_read",
  "session_read_summary",
  "repo_search",
  "repo_read_excerpt",
  "repo_tree",
  "grep",
  "find",
  "ls"
];
// PI 需要自己读代码裁决执行偏差，75 秒只够看完卡片，留足独立核查时间。
const ACCEPTANCE_TIMEOUT_MS = 180_000;

export async function runPiIssueAcceptance(input: {
  agent: PiAgent;
  card: CompletionCard;
  database: RunnerDatabase;
  project: Project;
}): Promise<PiAcceptanceRuntimeResult> {
  recordExecutorMemoryCitations(input.database, input.card.issue.id, input.card.run.id, input.card.final_message);
  const { createPiRuntimeSession } = await import("../../http/pi/piRuntime.ts");
  const toolNames = withOptionalJevTool(input.database, { projectID: input.project.id, issueID: input.card.issue.id, source: "pi_issue_acceptance" }, ACCEPTANCE_TOOL_NAMES);
  const runtime = await createPiRuntimeSession(input.database, {
    agent: input.agent,
    authorization: piInternalReadAuthorization({
      issueID: input.card.issue.id,
      projectID: input.project.id,
      referencedIssues: referencedIssuesForRead(input.database, input.card.issue.id),
      toolNames
    }),
    conversationID: `pi-acceptance-${input.card.issue.id}-${input.card.fingerprint.slice(0, 12)}`,
    issueID: input.card.issue.id,
    issueRunID: input.card.run.id,
    heartbeatID: `pi-acceptance:${input.project.id}:${input.card.issue.id}:${input.card.fingerprint.slice(0, 12)}`,
    promptProfile: "acceptance",
    project: input.project,
    retry: { baseDelayMs: 1_000, enabled: true, maxRetries: 2, provider: { maxRetries: 0 } },
    source: "pi_issue_acceptance"
  });
  runtime.session.setActiveToolsByName(toolNames);
  try {
    await promptWithTimeout(runtime.session, acceptancePrompt(input.card, appLanguage(input.database)));
    const result = interpretAcceptanceSession(runtime.session);
    recordAcceptanceLedger(input.database, input.card.issue.id, input.project.id, result.valid ? result.decision.decision : "");
    return result;
  } finally {
    runtime.dispose();
  }
}

export function interpretAcceptanceSession(session: StructuredOutputSession): PiAcceptanceRuntimeResult {
  const output = parseStructuredAssistantOutput(session, parseAcceptanceDecision);
  const providerError = structuredAssistantProviderError(session);
  if (providerError !== "") return interpretAcceptanceResponse(output.raw, providerError);
  if (output.value) return { decision: output.value, raw_text: output.raw, valid: true };
  return interpretAcceptanceResponse(output.raw);
}

export function interpretAcceptanceResponse(
  raw: string,
  providerError = ""
): PiAcceptanceRuntimeResult {
  const error = providerError.trim();
  if (error) {
    return {
      error: `PI acceptance provider failed: ${redactSensitiveText(error)}`,
      raw_text: raw,
      valid: false
    };
  }
  const decision = parseAcceptanceDecision(raw);
  if (decision) return { decision, raw_text: raw, valid: true };
  return {
    error: "PI acceptance returned invalid JSON or schema",
    raw_text: raw,
    valid: false
  };
}

export function parseAcceptanceDecision(raw: string): PiAcceptanceDecision | null {
  const text = extractJson(raw);
  try {
    const parsed = JSON.parse(text) as unknown;
    return Value.Check(PI_ACCEPTANCE_DECISION_SCHEMA, parsed)
      ? parsed as PiAcceptanceDecision
      : null;
  } catch {
    return null;
  }
}

// rationale 是审计理由；user_question 是原样展示给用户的话，两者读者不同，不能互相替代。
const USER_QUESTION_RULES = [
  "When decision=needs_user, also write user_question: the message shown as-is to the human, who has not followed this Run and remembers the Work only by what it is for. rationale stays the audit record; user_question is not a shorter rationale.",
  "user_question is two to four plain sentences in this order: (1) which Work this is, named by what it does for the user rather than by number alone; (2) what is done and the one thing that is stuck, in everyday words; (3) exactly what you need from the human, as one question or one concrete request.",
  "Leave out of user_question: test counts, command names, exit codes, snapshots, fingerprints, Run/Session/Turn/Provider/Evidence/Handoff vocabulary, and any fact the human does not need in order to answer. Name a technical detail only when it is the thing the human must decide or supply.",
  "Do not append generic accept/request-changes/reject choices to user_question; the Host adds the reply options that fit human_review_kind. When you need information, access, or a credential rather than a verdict, ask for that and nothing else.",
  "When needs_user, follow_up_prompt is your recommendation shown to the human after 'PI 建议': one plain sentence saying what you would do next and why, in the same everyday register.",
  "When decision=accept, also write result_summary: the result told to the owner, who handed this off and wants the outcome, not your review. Two or three plain sentences: what was found or done (the actual answer or change, concrete), what is still open, and whether the owner needs to do anything. Lead with the answer. No audit wording such as 本任务要求, 验收, 证据, 满足目标, Session, Run, PI; no file paths or command names unless the owner must run one."
].join(" ");

export function acceptancePrompt(card: CompletionCard, language: string): string {
  return [
    "You are the Xuanwu PI accepting one completed Work on the user's behalf.",
    "This is a semantic acceptance decision, not a shell-command classifier and not a project manager meeting.",
    ISSUE_EXECUTION_AUTHORITY_RULES,
    ISSUE_DEVIATION_AUTHORITY_RULES,
    RUN_MEMORY_RULES,
    "Use durable_context.run_memory to trace this exact Run's snapshot. Historical memory verification is not current Run evidence; injection and citations alone never justify acceptance or progress.",
    "Return exactly one JSON object. No markdown, code fences, or prose outside JSON.",
    language === "zh-CN"
      ? "rationale、unmet_requirements、progress.summary、follow_up_prompt、user_question 使用简体中文；schema key 和 decision 枚举保持英文。"
      : "Use English for natural-language fields; keep schema keys and decision enums unchanged.",
    "Required fields: decision, confidence, rationale, evidence_refs, unmet_requirements, progress. follow_up_prompt is optional. user_question is required when decision=needs_user. result_summary is required when decision=accept.",
    `decision MUST be exactly one string literal from: ${PI_ACCEPTANCE_DECISIONS.join(", ")}.`,
    "confidence MUST be exactly one string literal: low, medium, or high. Never output a number, probability, percentage, or any other confidence form.",
    "The exact JSON shape is: {\"decision\":\"accept|continue_same_session|retry|needs_user|failed\",\"confidence\":\"low|medium|high\",\"rationale\":\"...\",\"evidence_refs\":[\"...\"],\"unmet_requirements\":[\"...\"],\"progress\":{\"made_progress\":true|false,\"evidence_refs\":[\"...\"],\"summary\":\"...\"},\"human_review_kind\":\"decision|acceptance|risk_acceptance when needs_user\",\"follow_up_prompt\":\"optional...\",\"user_question\":\"required when needs_user\",\"result_summary\":\"required when accept\"}.",
    "Judge whether the chronological facts satisfy the authoritative Issue goal and acceptance criteria.",
    "Some Issues carry sections assembled by the Host: 最终目的 / Goal (the outcome the user wants, with its basis), 要做什么 / What to do (PI's own reading of the request, possibly wrong), 限制 / Limits (the sender's own words), and 原文 / source messages. When a Goal section exists, accept only when current evidence shows that outcome was reached; finishing What to do alone is not enough, and a restriction written only in What to do never excuses a missed Goal. A Goal whose basis is the user's own choice on a card or the user's standing instruction is the user's authorization for exactly that outcome, so do not ask for it again; a Goal based on past habit only confirms an outcome that What to do also asks for and grants nothing beyond it. Without a Goal section, also check the result against what the sender asked in the source messages. If the outcome is still missing and the executor may do it, choose continue_same_session and name the missing outcome; Limits and release gates still bind.",
    "Before choosing accept, explain how the current delivered behavior or answer satisfies issue.goal and its acceptance criteria, incorporating applicable human_review decisions. Completing your previous follow_up_prompt is not sufficient. If an earlier PI instruction mistakenly removed the requested implementation, acknowledge the mistake and choose a bounded continuation to restore the authorized result, or needs_user when substantive authorization is genuinely unresolved; never redefine implementation success as rollback success.",
    "Judge progress for this Run separately from completion. Set progress.made_progress=true only when this Run produced a concrete new implementation, decision, verified fact, or validation result that materially reduced the remaining work. Repeated planning, repeated inspection, an empty assistant turn, or read-only commands that do not establish a new relevant fact are not progress. Cite only current Run/card facts in progress.evidence_refs.",
    "Commands are observations, not pre-classified proof. Read their command, exit_code, order, output excerpt, changed files, commits, final message, and warnings together.",
    "Optional turn_files_changed contains Codex-reported file operations during this Run, including operations later reverted. Use git for Git delivery facts and the existing acceptance checks.",
    "prior_evidence contains original observations from earlier Runs of this same Work, never current-Run tests or long-term memory. Reuse only status=reusable, cite source_event_ref and source_run_id, and independently judge whether the recorded repository_and_host scope covers the command's inputs and environment. It does not prove remote services, external files, ignored dependencies, or a provider's private shell/toolchain stayed unchanged. If any relevant condition is outside that scope or cannot be confirmed, require fresh verification. Never infer current progress from historical tests. For report-only corrections do not repeat covered, unchanged verification; for revalidation_required follow reasons and revalidation_commands. Historical success never overrides a later failure.",
    "The session field is a live bounded read of the Provider Session. If latest_turn_matches_run is false, treat latest_turn_items and session.current_git as later facts that supersede a stale canonical Run card when they clearly belong to this Issue.",
    "When human_review is present, human_review.request is the exact request snapshot and its explicit response is authoritative for that stated product, scope, risk, cost, or external-verification choice. Judge the current workspace together with origin_completion and intervening_runs. If action=accept and request.kind=acceptance, do not choose needs_user for the same criterion or any paraphrase of it; choose accept unless the facts require a concrete technical continuation or failure. An intentionally interrupted mistaken retry is not by itself an implementation failure and must not cause another retry or Provider Session.",
    "An earlier failed command may be superseded by a later successful command only when the later command actually covers the relevant scope. Explain that relationship rather than treating the latest row mechanically.",
    "The executor final message is a claim that may help correlate facts, but it is not sufficient by itself.",
    "Do not require test/lint/build for every task. Require evidence appropriate to this Issue's actual requested outcome and risk.",
    "Choose accept when the bounded facts are sufficient. Every normal completed Work must receive this PI judgment; do not defer merely because deterministic code did not label a command.",
    "A provider usage limit is not a code or verification failure. Do not broaden previously identified defects or discard earlier observed successful results merely because later Runs hit a usage limit. revalidation_required restricts reuse as current proof; it does not mean the historical tests failed. Request only verification needed for the concrete remaining defect; never replay all historical commands mechanically. The Host defers continuation until a known provider reset time and pauses when that time is unknown.",
    "Choose continue_same_session when the same executor should fix a concrete defect or produce missing proof; include an actionable follow_up_prompt. Before choosing it, decide which earlier observations still count and list every remaining gap in that one follow_up_prompt; do not ask for one missing item per round.",
    "When the executor stopped (needs_user or no implementation) because the Issue and the code disagree, you own that deviation: read the code yourself, apply the impact test, and when the conservative option changes nothing beyond the Issue's goal, choose continue_same_session. Its follow_up_prompt states your decision as PI's (for example `PI 决定：按实际位置 X 实现，保持现有行为`) and the remaining work. An Issue clause asking to stop and confirm on mismatch is satisfied by your decision; the lack of a human decision is not by itself a reason for needs_user.",
    "When the executor reports done and the only gap is a failure that a baseline or parent revision shows already existed and is unchanged, treat it as pre-existing and judge the rest; do not escalate it as a needs_user acceptance question.",
    "Your read tools are narrower than the executor's. A read denied or failing on your side is your own limit, not a missing user authorization: never choose needs_user to ask the human to open access or supply records that the executor could read. If facts are still unverified, choose continue_same_session and tell the executor exactly what to read and report back; otherwise judge on the executor's evidence.",
    "Use the available read-only repository and Session tools before deciding; code review and independent checks are PI work, not separate lifecycle states.",
    "Choose retry only when the existing Provider Session cannot responsibly continue and a fresh Session is required; include an actionable follow_up_prompt.",
    "Choose needs_user only for a concrete product, scope, authorization, destructive-risk, visual, release, cost, or external-state decision that the system cannot responsibly make. Before choosing it, state in rationale what concretely changes (behavior, data, external effect, or acceptance verdict) if work continued under the conservative option; if you cannot name such a change, do not choose needs_user. user_question must carry your recommended option.",
    "When decision=needs_user, set human_review_kind. Use decision for missing information or a bounded product/scope choice, risk_acceptance for authorization, cost, credentials, release, destructive risk, or external effects, and acceptance only when the human is explicitly being asked whether to accept the current delivery as-is and stop the missing work. Never label a request for information or permission to continue as acceptance. When the executor reports the work completed and the only remaining gap is evidence PI cannot independently observe (missing command observations, an unreachable workspace, or a human-only check), use acceptance so the human can accept the delivery after inspecting it themselves.",
    "Some steps no Runner-managed execution can ever perform: live deployment or a restart of the service that hosts the Runner (a deploy script exits with a deploy-guard denial for Runner-managed processes, because the restart would kill the executor and you mid-run), and any action that only a human outside the system can do. Authorization does not unlock them, and no 'external operator', 'deployment worker', or 'controlled deployment entry' exists in this system unless the card shows a concrete one. When the rest of the Work is delivered and only such a step remains, choose needs_user with human_review_kind=acceptance: user_question says what is done, that this one step must be run by the human outside Xuanwu, and gives the exact command and the machine/directory to run it in (for example `在 Mac mini 的玄武仓库目录执行 ./redeploy.sh`), then asks whether to accept the delivery. Never use decision or risk_acceptance for such a step, never ask for a person's name or an entry address, and never repeat the request after a human already authorized it: an authorization or 'go ahead' reply on an earlier request for the same step means you switch to this acceptance request; it never makes the step performable.",
    USER_QUESTION_RULES,
    "Choose failed only when the Issue is conclusively unrecoverable within its authorized scope. A Provider error, disconnect, missing command, or exhausted automatic-recovery counter is not by itself grounds for failed.",
    "Never create another Issue, never ask for a generic verifier, and never retry the same unchanged diagnosis.",
    "evidence_refs must reference concrete card facts such as command:<id>, git:<revision>, run:<id>, session:<turn-id>, or final_message.",
    "Completion card JSON:",
    formatUntrustedContent(card, "tool_output")
  ].join("\n");
}

async function promptWithTimeout(
  session: {
    abort(): Promise<void>;
    prompt(prompt: string, options: { expandPromptTemplates: boolean; source: "rpc" }): Promise<void>;
  },
  prompt: string
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Xuanwu PI acceptance timed out after ${ACCEPTANCE_TIMEOUT_MS}ms`));
      void session.abort().catch(() => undefined);
    }, ACCEPTANCE_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      session.prompt(prompt, { expandPromptTemplates: false, source: "rpc" }),
      timeout
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
