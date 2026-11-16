import type { SqlMigration } from "../migrations.ts";

export const agentTurnProgressMigration: SqlMigration = {
  id: "131_agent_turn_progress",
  sql: `alter table agent_turns add column progress_json text not null default '{}';
    create index idx_issue_events_run_fact on issue_events(
      json_extract(payload, '$.issue_run_id'), id
    ) where type in ('run.telemetry_started.v1', 'run.provider_fact.v1') and json_valid(payload);`
};
