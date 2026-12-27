import { t } from "./i18n.ts";

/** 正在用的工具 → 主人看得懂的一句。分不清的只说在做事，不摆工具名。 */
const GROUPS = {
  doingWeb: ["web_search", "read_page", "research", "job_research"],
  doingRead: ["read_file", "list_files", "find_files", "take_file"],
  doingWrite: ["write_file", "edit_file", "move_files", "delete_file", "delete_files", "carry_file"],
  doingCommand: ["run_command"],
  doingCode: ["code", "job_code", "code_look", "job_code_look", "look_code"],
  doingLook: ["look_history", "look_letters", "look_daily", "look_projects", "look_sessions", "check_action"],
  doingIssues: ["look_issues", "save_issue", "move_issue", "reorder_issue"],
  doingMail: ["gmail_search", "gmail_read", "gmail_thread", "gmail_file"],
  doingMessage: ["send_message", "gmail_send", "session_send", "tell_owner"],
  doingNote: ["save_todo", "set_alarm", "remember", "forget", "save_skill", "set_project", "draft_project"],
} as const;
const WORDS = new Map(Object.entries(GROUPS).flatMap(([key, names]) => names.map(name => [name as string, key as keyof typeof GROUPS] as const)));

export const stepWords = (name: string): string => t(WORDS.get(name) ?? "doingOther");
