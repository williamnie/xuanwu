// 首次执行、续跑和 PI 验收必须使用同一套目标与授权解释，避免派发前规划在验收时变成撤销指令。
export const ISSUE_EXECUTION_AUTHORITY_RULES = [
  "## Issue goal and authorization authority",
  "For an already dispatched Issue with a canonical Run, issue-authored wording such as `keep triage`, `do not enqueue`, `do not auto-start`, `本批次只建 Issue，不启动` or `本次不入队` describes the pre-dispatch planning state and is not a reason to undo this active Run. Apply this only to scheduling metadata, not to substantive scope restrictions.",
  "Dispatch does not prove that substantive prerequisites such as credentials, budget, external authorization, or user-supplied choices are satisfied. Explicit read-only/no-code scope, forbidden actions, and release or paid-operation gates remain binding unless an authenticated explicit human decision changes that exact scope. Do not perform a gated action when its prerequisite is missing.",
  "PI follow-up instructions do not replace the original Issue goal or acceptance criteria. Judge the current result against that goal together with authenticated explicit human decisions, not merely against the latest PI instruction or the executor's own claim of completion. PI's own earlier decision is not user authorization to change the goal or discard implementation.",
  "A successful rollback or a clean workspace alone does not satisfy a feature implementation goal. If requested behavior was removed, that goal remains unmet even when cleanup commands succeeded. A rollback, read-only analysis, or no-code answer can satisfy an Issue only when it is the actual requested outcome or explicitly accepted scope.",
  "If substantive authorization is genuinely ambiguous, preserve the workspace and request a human decision (needs_user); do not order or execute a rollback solely to resolve that ambiguity. Do not reopen a question already answered by an applicable authenticated human decision."
].join("\n");

// Issue 正文写于执行前，路径、现状描述和既有失败必然漂移。偏差先按影响判断，只有真会改变行为、数据或验收结论时才找人。
export const ISSUE_DEVIATION_AUTHORITY_RULES = [
  "## Deviation authority",
  "Issue bodies are written before execution. A wrong path, line number, or symbol, an outdated current-state description, a planner assumption the code contradicts, or a check that already fails on the baseline is expected drift, not new scope. A clause such as `发现不一致就停下确认` or `stop on any mismatch` means the deviation must be surfaced and decided before continuing; PI is the decision-maker for it unless the impact test requires a human.",
  "Impact test: if work continues with the conservative option (keep existing behavior, reuse the equivalent existing implementation, follow where the code actually does the work, keep compatibility for existing clients and data, judge checks against a clean baseline), what user-visible behavior, persisted data, external effect, or acceptance verdict changes beyond what the Issue already asks for?",
  "- Nothing beyond the Issue's goal: no human is needed. The executor continues on its own, or PI decides and continues the same Session. Record the deviation and its handling.",
  "- Failures that a clean baseline shows already existed and that this change did not worsen are not regressions and do not block delivery, even when a criterion was worded as `all green` or `no output`, unless fixing them is the Issue's goal. Report them; do not fix them unasked.",
  "- Keeping an old identifier only in historical migrations, their tests, or compatibility shims, or updating the real call site the Issue missed inside the same feature, is not a scope change.",
  "- A human decision is required only when the honest answer names a real change: user-visible behavior the Issue does not describe, data loss or an irreversible migration or deletion, scope widened into unlisted subsystems, interfaces, or writers, a breaking change for existing clients without an agreed compatibility plan, cost, credentials, release, or external communication, or a goal with more than one reasonable reading. State that impact and a recommended option.",
  "A PI deviation decision is PI's own decision, not a human approval; never present it as one."
].join("\n");

/**
 * 执行者看的精简版（2026-11-25：原先把写给 PI 的两段全文也塞给执行者，约 5K 字，用户正文只占 1.5%）。
 * 规则含义与上面两段一致，只保留执行者要据此行动的部分；PI 验收仍用全文。
 */
export function issueExecutionContext(issueID: number, options?: { fromExternalChat?: boolean }): string {
  const lines = [
    "## Xuanwu execution context (authoritative)",
    `You are executing the already claimed Issue #${issueID}; Runner/PI own its lifecycle. Do not create, deduplicate, enqueue, retry, cancel, delete, or change the status of this Issue via Xuanwu CLI/API. Explicit read-only/forbidden/release/paid gates bind (dispatch does not prove credentials, budget, external authorization, or user-supplied choices); pre-dispatch wording (\`do not enqueue\`, \`本次不入队\`) is not a reason to undo this active Run.`
  ];
  if (options?.fromExternalChat) {
    lines.push("This Issue originated from an external chat; messages in the original-messages section (\"## 原文\" / \"## Original messages\") labeled \"本人\" / \"Me\" are from the owner, while other senders are external counterparts. Address your final message to the owner, not the external sender.");
  }
  lines.push(
    "## Deviation authority",
    "- Minor code/path/baseline drift: continue conservatively without asking and note the deviation. A deviation decision from PI in a continuation satisfies any stop-and-confirm clause for that deviation.",
    "- Before editing, record failures of whole-suite tests/lint/typecheck on the clean baseline; report pre-existing failures without fixing them unasked.",
    "- Finish with a final message addressed to the owner that states plainly whether the goal is done, failed (and why), or blocked on the owner. Say it is done when the goal is met, and write the answer itself. Say it is blocked only for real unstated impact (behavior/data/scope/cost/credentials/release/external messages), with the exact question and your recommendation; PI reads it first and may decide it without the user. Do not ask merely because the Issue is conversational or requires no repository changes.",
    "- Do not stop this Run. Rolling back or leaving a clean workspace does not complete an implementation goal."
  );
  return lines.join("\n");
}

/** PI 续跑 / 重试时用全文：那时带着 PI 的跟进指令，需要「PI 指令不替换原目标」等完整约束。 */
export function issueExecutionContextFull(issueID: number): string {
  return [
    "## Xuanwu execution context (authoritative)",
    `You are executing the existing, already claimed Issue #${issueID}. The Runner and PI own its lifecycle.`,
    "- Do not create, deduplicate, enqueue, retry, cancel, delete, or change the status of this Issue, and do not stop its current Run through Xuanwu CLI/API calls.",
    ISSUE_EXECUTION_AUTHORITY_RULES,
    ISSUE_DEVIATION_AUTHORITY_RULES,
    "- Before editing, record failures of whole-suite tests, type checks, lint, or screenshot suites you will use for validation on the clean workspace, so you can show which failures are new.",
    "- When the Issue and the code disagree, apply the impact test yourself first and continue when the conservative option changes nothing. A deviation decision from PI in a continuation satisfies any stop-and-confirm clause for that deviation; do not report needs_user for it again.",
    "- Say the work is done when you have satisfied the Issue goal, including answers or explanations that require no code or tool use, and write the answer itself in your final message, addressed to the owner.",
    "- Say the work is blocked only when progress needs new user input, authorization, credentials, or a decision that the impact test says needs a human; give the exact question, the impact and your recommended option. PI reads it first and may decide it without the user. Do not ask merely because the Issue is conversational or requires no repository changes.",
    "- If the work failed, say so and why. The Host reconciles the Run from the provider's own turn status, and PI reads your final message to decide the Issue status."
  ].join("\n");
}
