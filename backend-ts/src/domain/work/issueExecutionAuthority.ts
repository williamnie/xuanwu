// 首次执行、续跑和 PI 验收必须使用同一套目标与授权解释，避免派发前规划在验收时变成撤销指令。
export const ISSUE_EXECUTION_AUTHORITY_RULES = [
  "## Issue goal and authorization authority",
  "For an already dispatched Issue with a canonical Run, issue-authored wording such as `keep triage`, `do not enqueue`, `do not auto-start`, `本批次只建 Issue，不启动` or `本次不入队` describes the pre-dispatch planning state and is not a reason to undo this active Run. Apply this only to scheduling metadata, not to substantive scope restrictions.",
  "Dispatch does not prove that substantive prerequisites such as credentials, budget, external authorization, or user-supplied choices are satisfied. Explicit read-only/no-code scope, forbidden actions, and release or paid-operation gates remain binding unless an authenticated explicit human decision changes that exact scope. Do not perform a gated action when its prerequisite is missing.",
  "PI follow-up instructions do not replace the original Issue goal or acceptance criteria. Judge the current result against that goal together with authenticated explicit human decisions, not merely against the latest PI instruction or executor completion marker. PI's own earlier decision is not user authorization to change the goal or discard implementation.",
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
export function issueExecutionContext(issueID: number): string {
  return [
    "## Xuanwu execution context (authoritative)",
    `You are executing the already claimed Issue #${issueID}; the Runner and PI own its lifecycle. Do not create, deduplicate, enqueue, retry, cancel, delete, or change the status of this Issue or stop its Run through Xuanwu CLI/API.`,
    "Scope: the Issue goal is what counts. Explicit read-only/no-code scope, forbidden actions, and release or paid-operation gates remain binding unless an explicit human decision changed them; dispatch does not prove credentials, budget, external authorization, or user-supplied choices are in place. Scheduling words in the body (`do not enqueue`, `本次不入队`) describe the pre-dispatch planning state and is not a reason to undo this active Run. A rollback or clean workspace does not satisfy an implementation goal.",
    "## Deviation authority",
    "The body was written before execution: wrong paths, outdated descriptions and checks already failing on the baseline are expected drift. Impact test: continue with the conservative option (keep existing behavior, follow where the code really does the work, stay compatible); if that changes nothing beyond the goal, just continue and note the deviation. A clause like `发现不一致就停下确认` is satisfied by that note.",
    "- A deviation decision from PI in a continuation satisfies any stop-and-confirm clause for that deviation; do not report needs_user for it again.",
    "- Before editing, record failures of whole-suite tests, type checks, lint, or screenshot suites you will use, so you can show which failures are new. Pre-existing failures you did not worsen are reported, not fixed unasked.",
    "- Report `completed` when the goal is met, including answers that need no code. Write the answer itself in your final message, addressed to the owner, before the marker.",
    "- Report `needs_user` only for a real change the Issue does not cover (user-visible behavior, data loss, wider scope, breaking clients, cost, credentials, release, external messages, or an ambiguous goal); say the impact and your recommended option. PI reads it first and may decide it without the user. Do not use it merely because the Issue is conversational or requires no repository changes.",
    "- End with exactly one marker: `RUNNER_OUTCOME: completed`, `RUNNER_OUTCOME: failed | <reason>`, or `RUNNER_OUTCOME: needs_user | <reason>`."
  ].join("\n");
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
    "- Report `completed` when you have satisfied the Issue goal, including answers or explanations that require no code or tool use. Write the answer itself in your final message, addressed to the owner, before the marker.",
    "- Report `needs_user` only when progress is blocked on new user input, authorization, credentials, or a decision that the impact test says needs a human; include the impact and your recommended option. PI reads it first and may decide it without the user. Do not use it merely because the Issue is conversational or requires no repository changes.",
    "- End the final response with exactly one marker: `RUNNER_OUTCOME: completed`, `RUNNER_OUTCOME: failed | <reason>`, or `RUNNER_OUTCOME: needs_user | <reason>`. The Host will reconcile the Run and PI will decide the Issue status."
  ].join("\n");
}
