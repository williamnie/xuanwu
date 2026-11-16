import type { SqlMigration } from "../migrations.ts";

export const piMemoryCandidatesMigration: SqlMigration = {
  id: "134_pi_memory_candidates",
  sql: `create table pi_memory_candidates (
    id integer primary key autoincrement,
    run_date text not null,
    type text not null check(type in ('fact','preference','episode','rule_candidate')),
    about_project text,
    about_person text,
    text text not null check(length(trim(text)) > 0),
    may_expire text,
    sources_json text not null check(json_valid(sources_json) and json_type(sources_json)='array'),
    status text not null default 'pending' check(status in ('pending','consolidated','dropped')),
    created_at text not null,
    unique(run_date,type,text,sources_json)
  );
  create index idx_pi_memory_candidates_date_status on pi_memory_candidates(run_date,status);`
};
