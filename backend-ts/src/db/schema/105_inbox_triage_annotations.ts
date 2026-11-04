import type { SqlMigration } from "../migrations.ts";

/**
 * TD-5 第 7 节 / TD-1 10.2：处理记录 · 分拣调试里的人工标注。
 *
 * 每次分拣 run 至多一条：用户标"判断错了"并给出期望结论（六种之一）与项目，作为 TD-1 标注集的线上来源；
 * `event_ids_json` 是标注覆盖的他人消息（`external_events.id`），导出时换成插件给的 `external_id`。
 */
export const inboxTriageAnnotationsMigration: SqlMigration = {
  id: "105_inbox_triage_annotations",
  sql: `
create table if not exists inbox_triage_annotations (
  id integer primary key autoincrement,
  triage_run_id integer not null unique,
  inbox_chat_id integer not null,
  expected_conclusion text not null,
  expected_project text not null default '',
  note text not null default '',
  predicted_conclusion text not null default '',
  event_ids_json text not null default '[]',
  actor text not null default '',
  created_at text not null,
  updated_at text not null
);
create index if not exists idx_inbox_triage_annotations_chat on inbox_triage_annotations(inbox_chat_id, triage_run_id desc);
`
};
