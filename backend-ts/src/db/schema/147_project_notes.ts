import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0103 §8.5：哪些导入的笔记已经提炼进项目须知，提炼中断后从没做完的接着做。 */
export const projectNotesMigration: SqlMigration = {
  id: "147_project_notes",
  sql: `
create table project_note_sources (
  memory_id text primary key,
  project_id text not null,
  distilled_at text not null
);
create index idx_project_note_sources_project on project_note_sources(project_id);
`
};
