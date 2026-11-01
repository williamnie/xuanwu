import type { Database as SQLiteDatabase } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";
import { DEFAULT_PI_AGENT_ID } from "../defaultPiAgent.ts";
import { CHAT_LANGUAGE_MODE_PREFERENCE_KEY } from "../../i18n/chatLanguageMode.ts";
import {
  chatLanguageModeFromPersona,
  soulFromPersona,
  type LegacyPersonaFields
} from "../../pi/soul/soulFromPersona.ts";

export const PI_SOUL_MIGRATION_ACTOR = "migration:persona";

/**
 * TD-7：Soul 替代 persona。建 `pi_soul`（单行）与 `pi_soul_history`，并在 `pi_soul` 为空时从 persona 一次性迁移：
 * persona 文本字段进 Soul，`language_mode` 转为系统设置 `chat.language_mode`。persona 表保留（兼容窗与回滚）。
 */
export const piSoulMigration: SqlMigration = {
  id: "102_pi_soul",
  sql: "",
  apply(sqlite: SQLiteDatabase): void {
    sqlite.run(`
      create table if not exists pi_soul (
        id integer primary key check (id = 1),
        content text not null,
        revision integer not null default 1,
        updated_by text not null default '',
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )
    `);
    sqlite.run(`
      create table if not exists pi_soul_history (
        revision integer primary key,
        content text not null,
        updated_by text not null,
        updated_at text not null
      )
    `);
    migratePersonaToSoul(sqlite);
  }
};

/** 只在 `pi_soul` 为空且存在 persona 行时执行；导出供测试直接构造各种 persona 组合。 */
export function migratePersonaToSoul(sqlite: SQLiteDatabase, now = new Date()): boolean {
  if (sqlite.query("select 1 from pi_soul where id=1").get()) return false;
  const persona = legacyPersona(sqlite);
  if (persona === null) return false;
  const supervisor = sqlite.query<{ name: string }, [string]>("select name from pi_agents where id=?").get(DEFAULT_PI_AGENT_ID);
  const content = soulFromPersona(persona, supervisor?.name ?? "");
  const timestamp = now.toISOString();
  sqlite.run("insert into pi_soul (id, content, revision, updated_by, updated_at) values (1, ?, 1, ?, ?)", [
    content, PI_SOUL_MIGRATION_ACTOR, timestamp
  ]);
  sqlite.run("insert or replace into pi_soul_history (revision, content, updated_by, updated_at) values (1, ?, ?, ?)", [
    content, PI_SOUL_MIGRATION_ACTOR, timestamp
  ]);
  // 已有的系统设置不覆盖。
  sqlite.run("insert or ignore into app_preferences (key, value, updated_at) values (?, ?, ?)", [
    CHAT_LANGUAGE_MODE_PREFERENCE_KEY, chatLanguageModeFromPersona(persona), timestamp
  ]);
  return true;
}

function legacyPersona(sqlite: SQLiteDatabase): LegacyPersonaFields | null {
  const table = sqlite.query("select name from sqlite_master where type='table' and name='pi_persona'").get();
  if (!table) return null;
  const row = sqlite.query<Record<string, unknown>, [string]>(
    "select enabled, personality, communication_style, verbosity, language_mode from pi_persona where supervisor_id=?"
  ).get(DEFAULT_PI_AGENT_ID);
  if (!row) return null;
  return {
    enabled: Number(row.enabled) === 1 ? 1 : 0,
    personality: String(row.personality ?? ""),
    communication_style: String(row.communication_style ?? ""),
    verbosity: String(row.verbosity ?? "adaptive"),
    language_mode: String(row.language_mode ?? "system")
  };
}
