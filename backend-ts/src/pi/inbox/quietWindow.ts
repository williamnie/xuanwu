import type { RunnerDatabase } from "../../db/database.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";

export const DEFAULT_QUIET_SEC = 120;
export const DEFAULT_MAX_WAIT_SEC = 600;
export const FAST_QUIET_SEC = 90;
// 连续发消息/截图时最多聚合 4 分钟，避免 2 分钟硬切段漏掉后半段补充信息。
export const FAST_MAX_WAIT_SEC = 240;
export type QuietWindow = { quietSec: number; maxWaitSec: number };

/** 只看当前 pending 的 @ 信号，已分拣或仅作上下文的消息不影响下一段。 */
export function quietWindowFor(db: RunnerDatabase, chat: InboxChatRecord): QuietWindow {
  const fast = chat.chat_type === "direct" || (chat.chat_type === "group" && !!db.sqlite.query<{ id: number }, [number]>(
    `select id from external_events where inbox_chat_id=? and inbox_status='pending'
     and json_type(normalized_message_json, '$.hints.mentions_self')='true' limit 1`
  ).get(chat.id));
  return fast
    ? { quietSec: FAST_QUIET_SEC, maxWaitSec: FAST_MAX_WAIT_SEC }
    : { quietSec: DEFAULT_QUIET_SEC, maxWaitSec: DEFAULT_MAX_WAIT_SEC };
}

/** 每个显式参数分别覆盖默认档位，包含 0（测试和回放）。 */
export function effectiveQuietWindow(db: RunnerDatabase, chat: InboxChatRecord, overrides: Partial<QuietWindow>): QuietWindow {
  const defaults = quietWindowFor(db, chat);
  return { quietSec: overrides.quietSec ?? defaults.quietSec, maxWaitSec: overrides.maxWaitSec ?? defaults.maxWaitSec };
}
