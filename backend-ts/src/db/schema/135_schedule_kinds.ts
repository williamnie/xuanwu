import type { SqlMigration } from "../migrations.ts";

/**
 * 定时任务按 workflow_ref 显式区分类型（见 domain/automation/scheduleKinds.ts）。
 * 把 PI 早先保存的一次性入队记录（workflow:implement@1 + issue.schedule_enqueue 命名空间）
 * 改成 workflow:issue-enqueue@1；已经执行完的一次性记录归档，不再堆在列表里。
 */
export const scheduleKindsMigration: SqlMigration = {
  id: "135_schedule_kinds",
  sql: `
update automation_definitions set workflow_ref='workflow:issue-enqueue@1'
where workflow_ref='workflow:implement@1' and idempotency_namespace like 'issue.schedule_enqueue:%';
update automation_definitions
set status='archived', revision=revision+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
where workflow_ref='workflow:issue-enqueue@1' and status='active' and next_run_at is null
  and exists (select 1 from automation_runs r where r.automation_id=automation_definitions.id and r.status in ('succeeded','skipped'))
  and not exists (select 1 from automation_runs r where r.automation_id=automation_definitions.id and r.status in ('queued','running'));
`
};
