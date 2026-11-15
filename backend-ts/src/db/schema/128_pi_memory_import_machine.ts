import type { SqlMigration } from "../migrations.ts";

export const piMemoryImportMachineMigration: SqlMigration = {
  id: "128_pi_memory_import_machine",
  sql: `
alter table pi_memory_import_candidates add column machine text not null default 'local';
-- 历史重复行优先保留用户已作出的决定；同状态取最早候选。
delete from pi_memory_import_candidates where id not in (
  select id from (
    select id, row_number() over (partition by origin, content_hash order by
      case status when 'imported' then 0 when 'ignored' then 1 else 2 end, id) as position
    from pi_memory_import_candidates
  ) where position=1
);
create unique index idx_pi_memory_import_unique_content on pi_memory_import_candidates(origin, content_hash);
`
};
