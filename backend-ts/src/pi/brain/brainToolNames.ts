/** R3/R4 新增工具的名字。单独放一个没有依赖的文件，工具注册表在模块顶层就要用。 */
export const PI_BRAIN_READ_TOOL_NAMES = ["inbox_overview", "inbox_chat_read", "feed_read", "brain_events_list", "know_lookup", "person_lookup"] as const;

/** R4：只出待确认卡片、改待确认卡片的两个工具。它们不执行任何动作，执行仍要用户在卡片上点。 */
export const PI_BRAIN_WRITE_TOOL_NAMES = ["dispatch_plan_propose", "proposal_revise"] as const;

/** ADR-XW-0101：出候选技能卡（只出卡，留下 / 删除由用户点）。 */
export const PI_SKILL_CANDIDATE_TOOL_NAMES = ["skill_candidate_propose"] as const;

/** R7：主动回合（proactive 场景）只给的只读工具：R3 的全局工具 + 任务、Work、项目、记忆。没有任何写工具，说话由代码按输出投递。 */
export const PROACTIVE_TOOL_NAMES = [
  ...PI_BRAIN_READ_TOOL_NAMES, "issue_list", "issue_read", "work_list", "work_read", "project_status", "memory_search"
] as const;

/** R5：收件箱审议（inbox_review 场景）只给的只读工具。不给写工具、技能、MCP，也不给 R3 的全局工具。 */
export const INBOX_REVIEW_TOOL_NAMES = [
  "issue_list", "issue_read", "issue_status_summary", "work_list", "work_read",
  "project_list", "project_status", "session_list", "memory_search"
] as const;
