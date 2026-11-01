/** ADR-XW-0098 2.6：提醒载体的常量（无依赖，供调度器与执行器共用，避免循环引用）。 */

/** 提醒的 workflow 标记（不在工作流注册表里；执行器在解析工作流之前就分流）。 */
export const REMINDER_NOTIFY_WORKFLOW_REF = "workflow:xuanwu.reminder.notify@1";
export const REMINDER_PERMISSION_POLICY_REF = "reminder-policy:notify-user-only";
