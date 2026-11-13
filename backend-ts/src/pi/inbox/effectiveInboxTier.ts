import type { RunnerDatabase } from "../../db/database.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { resolveInboxTier } from "./inboxTier.ts";
import { isSystemAccountChat } from "./systemAccounts.ts";

/** 与会话列表的生效档位同一解析（不含插件默认档位：被插件默认排除的会话本来就不会有分拣提案）。 */
export function effectiveTier(db: RunnerDatabase, chat: InboxChatRecord): string {
  const counterpart = chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  const person = counterpart ? findInboxPerson(db, chat.source, counterpart) : null;
  return resolveInboxTier({
    chatType: chat.chat_type, chatOverride: chat.tier_override, personOverride: person?.tier_override ?? "",
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, person?.display_name)
  }).tier;
}

