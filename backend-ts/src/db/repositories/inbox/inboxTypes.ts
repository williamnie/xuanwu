/** TD-1 3.2 / 5.2 的枚举。档位与 TD-2 manifest 的 SourceTier 同一组取值。 */
export const INBOX_TIERS = ["triage", "context_only", "excluded"] as const;
export type InboxTier = typeof INBOX_TIERS[number];
/** '' 表示没有显式设置，走下一级。 */
export type InboxTierOverride = InboxTier | "";

export const INBOX_CHAT_STATES = ["idle", "collecting", "triaging", "waiting_model", "failed"] as const;
export type InboxChatState = typeof INBOX_CHAT_STATES[number];

export const INBOX_CHAT_TYPES = ["direct", "group", "email_thread", "other"] as const;
export type InboxChatType = typeof INBOX_CHAT_TYPES[number];

/** external_events.inbox_status；'' 表示不属于 Inbox。 */
export const INBOX_EVENT_STATUSES = ["", "pending", "covered", "context", "dropped"] as const;
export type InboxEventStatus = typeof INBOX_EVENT_STATUSES[number];

/**
 * external_events.origin（TD-2 5.4 / 6.1）：'' = 插件实时推送；`history` = history 读回（含断档补拉）；
 * `xuanwu_sent` = 玄武经插件 send 代发的消息被渠道推回（影子评测不把它当作用户本人回复）。
 */
export const INBOX_EVENT_ORIGINS = ["", "history", "xuanwu_sent"] as const;
export type InboxEventOrigin = typeof INBOX_EVENT_ORIGINS[number];

export function inboxTierOverride(value: unknown): InboxTierOverride {
  if (value === "" || value === undefined || value === null) return "";
  if (INBOX_TIERS.includes(value as InboxTier)) return value as InboxTier;
  throw new Error(`tier must be one of: ${INBOX_TIERS.join(", ")}`);
}

export function inboxChatType(value: unknown): InboxChatType {
  return INBOX_CHAT_TYPES.includes(value as InboxChatType) ? value as InboxChatType : "other";
}

export function inboxChatState(value: unknown): InboxChatState {
  return INBOX_CHAT_STATES.includes(value as InboxChatState) ? value as InboxChatState : "idle";
}
