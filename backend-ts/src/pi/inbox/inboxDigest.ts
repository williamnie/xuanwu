/**
 * 待我处理顶部那一句汇报和"我替你处理了"（docs/design/personal-agent-experience.md 5.1）。
 * 窗口：从上一份早 / 晚报到现在（没有简报时为最近 24 小时，与简报一致）。只读统计，不改状态。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { INBOX_AUTONOMY_AUTO_EXECUTED_EVENT } from "../actions/inboxAutonomy.ts";
import { briefWindowStart } from "../briefs/briefFacts.ts";
import { recentClosures, type ClosedRecord } from "./replyClose.ts";
import { SELF_REPLY_ACTOR } from "./selfReplySupersede.ts";

export type InboxDigest = {
  window_start: string;
  new_messages: number;
  chats: number;
  /** 还有待分拣消息的会话数 */
  triaging: number;
  handled: {
    /** 分拣判为不用管 */
    ignored: number;
    /** 记住了 */
    remembered: number;
    /** 按放权自动做了（含默认建好的 triage issue） */
    auto_done: number;
    /** 你自己回过了，草稿作废 */
    replied_by_you: number;
    /** 你的回复说明办完了，Pi 关掉的待办 / 工程活（可撤销） */
    closed_by_reply: number;
  };
  /** 最近关掉的那几次，带撤销 id */
  closed: ClosedRecord[];
};

export function inboxDigest(db: RunnerDatabase, now = new Date()): InboxDigest {
  const from = briefWindowStart(db, now);
  const to = now.toISOString();
  const closures = recentClosures(db, from);
  const conclusions = (conclusion: string) => count(db, `select count(*) as n from inbox_decisions where conclusion=?
    and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)`, conclusion, from, to);
  return {
    window_start: from,
    new_messages: count(db, `select count(*) as n from external_events where inbox_chat_id>0 and is_self=0
      and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)`, from, to),
    chats: count(db, `select count(distinct inbox_chat_id) as n from external_events where inbox_chat_id>0 and is_self=0
      and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)`, from, to),
    triaging: count(db, "select count(distinct inbox_chat_id) as n from external_events where inbox_chat_id>0 and inbox_status='pending'"),
    handled: {
      ignored: conclusions("ignore"),
      remembered: conclusions("remember"),
      auto_done: count(db, `select count(*) as n from pi_action_events where event_type=?
        and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)`, INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, from, to),
      replied_by_you: count(db, `select count(*) as n from pi_action_events where actor=? and event_type='inbox.draft_superseded_by_self_reply'
        and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)`, SELF_REPLY_ACTOR, from, to),
      closed_by_reply: closures.reduce((sum, record) => sum + record.items.length, 0)
    },
    closed: closures
  };
}

export function count(db: RunnerDatabase, sql: string, ...params: string[]): number {
  return Number(db.sqlite.query<{ n: number }, string[]>(sql).get(...params)?.n ?? 0);
}
