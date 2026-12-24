import type { RunnerDatabase } from "../db/database.ts";
import { appContactMatterId } from "../pi/contact/appContactDelivery.ts";
import { bt } from "../i18n/text.ts";

/**
 * 手机对话里玄武主动发的消息（任务做完、联系我、提醒、记下了……）只写进 app_messages，
 * 不经过 Pi 会话回合，所以玄武自己的上下文和网页上同一会话的转录都看不到它们，
 * 用户接着说「部署下」时玄武就不知道指的是哪件事。
 *
 * 这里把这些消息补进 xuanwu-mobile 的 Pi 会话：下一回合开始前写成 custom_message
 * （进模型上下文、落 session 文件，网页转录也能读到）；还没补进去的，网页转录先按 app_messages 补显示。
 */
export const APP_NOTICE_CUSTOM_TYPE = "xuanwu-app-notice";
/** 一次最多补多少条，防止很久没聊时把一大串旧消息一次塞进上下文。 */
const APP_NOTICE_SYNC_LIMIT = 20;
/** 动作有结果后玄武接着说的话：本来就是这段会话里的回复，只是走联系主人的渠道写进信息流。 */
export const APP_ACTION_RESULT_KEY_PREFIX = "action_result:";
/** 手机对话回合写入的消息 id 形如 `<uuid>:0`（用户）/ `<uuid>:1`（玄武回复），这些本来就在会话里。 */
const TURN_MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:\d+$/i;

export type AppNotice = { id: string; text: string; created_at: string };
export type AppNoticeDetails = { app_message_id: string; created_at: string; text: string };

export type SessionEntryLike = {
  type?: unknown;
  customType?: unknown;
  details?: unknown;
  timestamp?: unknown;
};

/** 会话里已经补过哪些消息、补到什么时间；没补过任何一条时，从会话里最后一条对话消息之后开始。 */
export function appNoticeSyncState(entries: Iterable<SessionEntryLike>): { synced: Set<string>; since: string } {
  const synced = new Set<string>();
  let lastNotice = "";
  let lastMessage = "";
  for (const entry of entries) {
    if (entry.type === "custom_message" && entry.customType === APP_NOTICE_CUSTOM_TYPE) {
      const details = entry.details as Partial<AppNoticeDetails> | undefined;
      if (typeof details?.app_message_id === "string") synced.add(details.app_message_id);
      if (typeof details?.created_at === "string" && details.created_at > lastNotice) lastNotice = details.created_at;
    } else if (entry.type === "message" && typeof entry.timestamp === "string" && entry.timestamp > lastMessage) {
      lastMessage = entry.timestamp;
    }
  }
  return { synced, since: lastNotice || lastMessage };
}

/** 还没进会话的玄武主动消息，按时间正序。 */
export function pendingAppNotices(db: RunnerDatabase, state: { synced: Set<string>; since: string }): AppNotice[] {
  const rows = db.sqlite.query<AppNotice, [string, number]>(
    "select id, text, created_at from app_messages where role='xuanwu' and created_at>? order by created_at desc limit ?"
  ).all(state.since, APP_NOTICE_SYNC_LIMIT * 4);
  return rows
    .filter(row => !TURN_MESSAGE_ID.test(row.id) && !row.id.startsWith(`contact:${APP_ACTION_RESULT_KEY_PREFIX}`) && !state.synced.has(row.id) && row.text.trim() !== "")
    .slice(0, APP_NOTICE_SYNC_LIMIT)
    .reverse();
}

/** 进模型上下文的正文：custom_message 会以 user 角色交给模型，所以写明这是玄武自己先前发出的。 */
export function appNoticeModelText(notice: AppNotice): string {
  const matterId = appContactMatterId(notice.id);
  const text = bt("b.app.appNoticeSessionSync.1", { created_at: notice.created_at, text: notice.text });
  return matterId ? `[matter_id=${matterId}] ${text}` : text;
}

type NoticeSession = {
  sessionManager: { getEntries(): SessionEntryLike[] };
  sendCustomMessage(message: { customType: string; content: string; display: boolean; details: AppNoticeDetails }): Promise<void>;
};

/** 在回合开始前调用（会话空闲、尚未订阅事件）；返回补进去的条数。 */
export async function syncAppNoticesIntoSession(db: RunnerDatabase, session: NoticeSession): Promise<number> {
  const notices = pendingAppNotices(db, appNoticeSyncState(session.sessionManager.getEntries()));
  for (const notice of notices) {
    await session.sendCustomMessage({
      customType: APP_NOTICE_CUSTOM_TYPE,
      content: appNoticeModelText(notice),
      display: true,
      details: { app_message_id: notice.id, created_at: notice.created_at, text: notice.text }
    });
  }
  return notices.length;
}
