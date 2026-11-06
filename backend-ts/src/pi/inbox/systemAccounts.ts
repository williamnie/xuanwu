/**
 * 系统号（docs/design/personal-agent-experience.md 10.3）：钉钉电话、AI听记助手这类只发通知、
 * 没有人在等你回复的账号。单聊对方是系统号时默认"不看"（excluded），用户在会话或人上设过档位时以用户为准。
 *
 * 只认名字：这些账号的显示名是平台固定的；群里不判断（群名不代表发言人）。
 */
import type { InboxChatType } from "../../db/repositories/inbox/inboxTypes.ts";

export const SYSTEM_ACCOUNT_NAMES: ReadonlySet<string> = new Set([
  "钉钉电话",
  "AI听记助手",
  "钉钉小秘书",
  "钉钉团队",
  "工作通知",
  "钉钉会议",
  "钉钉文档",
  "钉钉日志",
  "钉钉审批",
  "钉钉待办",
  "钉钉日程",
  "钉盘",
  "智能人事",
  "DING",
  "闪记",
]);

export function isSystemAccountName(name: string | null | undefined): boolean {
  return SYSTEM_ACCOUNT_NAMES.has(String(name ?? "").trim());
}

/** 单聊的对方是不是系统号：看会话名和对方的显示名。 */
export function isSystemAccountChat(chatType: InboxChatType, ...names: Array<string | null | undefined>): boolean {
  return chatType === "direct" && names.some(isSystemAccountName);
}
