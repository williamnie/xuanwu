import type { SqlMigration } from "../migrations.ts";

/**
 * personal-agent-experience 10.3 的存量修正：
 *
 * 1. 插件没认出本人时，单聊的会话名和回复目标被写成了本人（会话显示成"Nie ZhiHai 聂志海"，回复会发给自己）。
 *    会话名换成对方最近一次的显示名，回复目标换成对方最近一条消息带的回复目标；找不到对方的不动。
 * 2. 单聊对方是系统号（钉钉电话等）、用户没在会话上设过档位的：已经排进分拣的消息改为背景，会话回到空闲。
 *    名单与 pi/inbox/systemAccounts.ts 一致。
 */
const SYSTEM_NAMES = ["钉钉电话", "AI听记助手", "钉钉小秘书", "钉钉团队", "工作通知", "钉钉会议", "钉钉文档", "钉钉日志", "钉钉审批", "钉钉待办", "钉钉日程", "钉盘", "智能人事", "DING", "闪记"]
  .map((name) => `'${name}'`).join(", ");

export const inboxOwnLineAndSystemAccountsMigration: SqlMigration = {
  id: "109_inbox_own_line_and_system_accounts",
  sql: `
update inbox_chats
set label = (
  select e.actor from external_events e
  where e.inbox_chat_id = inbox_chats.id and e.is_self = 0 and e.actor <> ''
  order by e.occurred_at desc, e.id desc limit 1
)
where chat_type = 'direct' and label <> ''
  and exists (select 1 from external_events s where s.inbox_chat_id = inbox_chats.id and s.is_self = 1 and s.actor = inbox_chats.label)
  and exists (select 1 from external_events o where o.inbox_chat_id = inbox_chats.id and o.is_self = 0 and o.actor <> '');

update inbox_chats
set reply_target_json = (
  select json(json_extract(e.raw_json, '$.reply_target')) from external_events e
  where e.inbox_chat_id = inbox_chats.id and e.is_self = 0 and json_type(e.raw_json, '$.reply_target') = 'object'
  order by e.occurred_at desc, e.id desc limit 1
)
where chat_type = 'direct' and json_valid(reply_target_json)
  and json_extract(reply_target_json, '$.openDingtalkId') in (
    select s.sender_key from external_events s where s.inbox_chat_id = inbox_chats.id and s.is_self = 1 and s.sender_key <> ''
  )
  and exists (
    select 1 from external_events o
    where o.inbox_chat_id = inbox_chats.id and o.is_self = 0 and json_type(o.raw_json, '$.reply_target') = 'object'
  );

update external_events
set inbox_status = 'context'
where inbox_status = 'pending' and inbox_chat_id in (
  select id from inbox_chats where chat_type = 'direct' and tier_override = '' and label in (${SYSTEM_NAMES})
);

update inbox_chats
set state = 'idle', pending_since = '', due_at = ''
where chat_type = 'direct' and tier_override = '' and label in (${SYSTEM_NAMES}) and state in ('collecting', 'waiting_model', 'failed');
`
};
