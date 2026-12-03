import type { RunnerDatabase } from "../../db/database.ts";
import { archiveInboxBacklogBefore } from "../../db/repositories/inbox/inboxChatSchedule.ts";
import { readUserTimeZone } from "../contact/userSchedule.ts";
import { zonedDayStart } from "../actions/inboxAutonomySettings.ts";

const KEY = "inbox.enabled";

/** 默认开：只有用户明确关过才算关。 */
export function autoTriageEnabled(db: RunnerDatabase): boolean {
  return storedValue(db) !== "false";
}

/**
 * 没设过开关的库第一次启动时落成「开」。以前默认是关的，升级上来的库可能积压了很多消息：
 * 和手动打开一样，今天之前的只当历史，不一次性补分拣。
 */
export function initializeAutoTriage(db: RunnerDatabase, now = new Date()): void {
  db.transaction(() => {
    if (storedValue(db) === undefined) turnOnAutoTriage(db, now);
  }).immediate();
}

/** 打开自动分拣并归档今天之前的积压，返回涉及的会话数。 */
export function turnOnAutoTriage(db: RunnerDatabase, now: Date): number {
  setAutoTriageEnabled(db, true, now);
  return archiveInboxBacklogBefore(db, zonedDayStart(now, readUserTimeZone(db).time_zone).toISOString(), now);
}

function storedValue(db: RunnerDatabase): string | undefined {
  return db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(KEY)?.value;
}

export function setAutoTriageEnabled(db: RunnerDatabase, enabled: boolean, now: Date): void {
  db.sqlite.run(
    `insert into app_preferences (key, value, updated_at) values (?, ?, ?)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
    [KEY, String(enabled), now.toISOString()]
  );
}
