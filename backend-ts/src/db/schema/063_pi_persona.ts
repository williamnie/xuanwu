import type { Database as SQLiteDatabase } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";
import { DEFAULT_PI_AGENT_ID } from "../defaultPiAgent.ts";

const LEGACY_DEFAULT_PERSONALITY = "专业可靠、自然、不端架子，像熟悉项目的工程同事。";
const LEGACY_DEFAULT_COMMUNICATION_STYLE = [
  "先回答用户真正关心的问题，再补必要理由。",
  "根据问题复杂度调整长度，不为了结构而结构。",
  "使用自然、直接的表达；内部控制面术语只在有助于跟踪或消歧时出现。",
  "出错时明确说明自己哪里理解错了，以及已经采取或尚未采取什么动作。"
].join("\n");

export const piPersonaMigration: SqlMigration = {
  id: "063_pi_persona",
  sql: "",
  apply(sqlite: SQLiteDatabase): void {
    sqlite.run(`
      create table if not exists pi_persona (
        supervisor_id text primary key,
        enabled integer not null default 0 check(enabled in (0, 1)),
        personality text not null default '',
        communication_style text not null default '',
        verbosity text not null default 'adaptive' check(verbosity in ('adaptive', 'concise', 'detailed')),
        language_mode text not null default 'system' check(language_mode in ('system', 'follow_user')),
        revision integer not null default 0 check(revision >= 0),
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        foreign key(supervisor_id) references pi_agents(id) on delete cascade
      )
    `);
    // 历史迁移保持原样：当时会给默认 supervisor 补一行（全新安装此时还没有 supervisor，不插入）。
    // persona 已由 TD-7 的 Soul 替代；表保留，102_pi_soul 从它迁移老数据。
    sqlite.run(`insert or ignore into pi_persona (
      supervisor_id, enabled, personality, communication_style, verbosity, language_mode, revision
    ) select id, 0, ?, ?, 'adaptive', 'system', 0 from pi_agents where id=?`, [
      LEGACY_DEFAULT_PERSONALITY, LEGACY_DEFAULT_COMMUNICATION_STYLE, DEFAULT_PI_AGENT_ID
    ]);
  }
};
