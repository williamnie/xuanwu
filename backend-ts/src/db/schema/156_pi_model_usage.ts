import type { SqlMigration } from "../migrations.ts";

/** 每次模型调用一行：每日预算闸门按 day 汇总花费，用量报告按 source 看钱花在哪（pi/runtime/modelBudget.ts）。 */
export const piModelUsageMigration: SqlMigration = {
  id: "156_pi_model_usage",
  sql: `
create table pi_model_usage (
  id integer primary key autoincrement,
  day text not null,
  source text not null default '',
  provider text not null default '',
  model text not null default '',
  input_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd real not null default 0,
  created_at text not null
);
create index idx_pi_model_usage_day on pi_model_usage(day);
`
};
