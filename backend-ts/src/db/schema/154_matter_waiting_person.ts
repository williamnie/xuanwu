import type { SqlMigration } from "../migrations.ts";

export const matterWaitingPersonMigration: SqlMigration = {
  id: "154_matter_waiting_person",
  sql: `
alter table matters add column waiting_person_key text not null default '';
alter table matters add column waiting_topic text not null default '';
alter table matters add column follow_up_after text not null default '';
create index matter_waiting_person on matters(waiting_person_key)
  where status = 'waiting_others' and merged_into = 0 and waiting_person_key <> '';
`
};
