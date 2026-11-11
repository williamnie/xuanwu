/** R3/R4 新增工具的名字。单独放一个没有依赖的文件，工具注册表在模块顶层就要用。 */
export const PI_BRAIN_READ_TOOL_NAMES = ["inbox_overview", "inbox_chat_read", "feed_read", "brain_events_list", "person_lookup"] as const;

/** R4：只出待确认卡片、改待确认卡片的两个工具。它们不执行任何动作，执行仍要用户在卡片上点。 */
export const PI_BRAIN_WRITE_TOOL_NAMES = ["dispatch_plan_propose", "proposal_revise"] as const;
