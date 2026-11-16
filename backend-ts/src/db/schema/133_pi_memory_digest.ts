import type { SqlMigration } from "../migrations.ts";

export const piMemoryDigestMigration: SqlMigration = {
  id: "133_pi_memory_digest",
  sql: `create table pi_memory_digest (
    id integer primary key check (id = 1),
    content text not null,
    about_you text not null,
    projects text not null,
    people text not null,
    rules text not null,
    revision integer not null default 1,
    generated_at text not null,
    generated_by text not null check (generated_by in ('rule', 'model'))
  );`
};
