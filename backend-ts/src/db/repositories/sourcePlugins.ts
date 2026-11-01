/**
 * TD-2 第 9.1 节 `source_plugins` 的读写。业务规则（安装、升级、审计）在
 * integrations/sourcePlugins/pluginRegistry.ts，本文件只做持久化。
 */
import type { RunnerDatabase } from "../database.ts";

export type SourcePluginOrigin = "catalog" | "local";
export type SourcePluginSettingValue = string | string[] | boolean;

export type SourcePluginRecord = {
  id: string;
  plugin_id: string;
  version: string;
  origin: SourcePluginOrigin;
  host: string;
  enabled: boolean;
  settings: Record<string, SourcePluginSettingValue>;
  secret_refs: Record<string, string>;
  cursor: string;
  health: Record<string, unknown>;
  gaps: unknown[];
  installed_at: string;
  updated_at: string;
};

type Row = {
  id: string; plugin_id: string; version: string; origin: string; host: string; enabled: number;
  settings_json: string; secret_refs_json: string; cursor: string; health_json: string; gap_json: string;
  installed_at: string; updated_at: string;
};

const COLUMNS = `id, plugin_id, version, origin, host, enabled, settings_json, secret_refs_json, cursor,
  health_json, gap_json, installed_at, updated_at`;

export function getSourcePlugin(db: RunnerDatabase, id: string): SourcePluginRecord | null {
  const row = db.sqlite.query<Row, [string]>(`select ${COLUMNS} from source_plugins where id=?`).get(id);
  return row ? mapRow(row) : null;
}

export function listSourcePlugins(db: RunnerDatabase): SourcePluginRecord[] {
  return db.sqlite.query<Row, []>(`select ${COLUMNS} from source_plugins order by id`).all().map(mapRow);
}

export function insertSourcePlugin(db: RunnerDatabase, input: {
  id: string; plugin_id: string; version: string; origin: SourcePluginOrigin; host?: string;
  settings: Record<string, SourcePluginSettingValue>;
}, now = new Date()): SourcePluginRecord {
  const at = now.toISOString();
  db.sqlite.run(
    `insert into source_plugins (id, plugin_id, version, origin, host, enabled, settings_json, installed_at, updated_at)
     values (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [input.id, input.plugin_id, input.version, input.origin, input.host ?? "local", JSON.stringify(input.settings), at, at]
  );
  return getSourcePlugin(db, input.id)!;
}

export type SourcePluginPatch = Partial<{
  version: string; host: string; enabled: boolean;
  settings: Record<string, SourcePluginSettingValue>; secret_refs: Record<string, string>;
  cursor: string; health: Record<string, unknown>; gaps: unknown[];
}>;

export function updateSourcePlugin(db: RunnerDatabase, id: string, patch: SourcePluginPatch, now = new Date()): void {
  const sets: string[] = [];
  const values: Array<string | number> = [];
  const put = (column: string, value: string | number) => { sets.push(`${column}=?`); values.push(value); };
  if (patch.version !== undefined) put("version", patch.version);
  if (patch.host !== undefined) put("host", patch.host);
  if (patch.enabled !== undefined) put("enabled", patch.enabled ? 1 : 0);
  if (patch.settings !== undefined) put("settings_json", JSON.stringify(patch.settings));
  if (patch.secret_refs !== undefined) put("secret_refs_json", JSON.stringify(patch.secret_refs));
  if (patch.cursor !== undefined) put("cursor", patch.cursor);
  if (patch.health !== undefined) put("health_json", JSON.stringify(patch.health));
  if (patch.gaps !== undefined) put("gap_json", JSON.stringify(patch.gaps));
  if (sets.length === 0) return;
  put("updated_at", now.toISOString());
  db.sqlite.run(`update source_plugins set ${sets.join(", ")} where id=?`, [...values, id]);
}

export function deleteSourcePlugin(db: RunnerDatabase, id: string): boolean {
  return db.sqlite.run("delete from source_plugins where id=?", [id]).changes > 0;
}

function mapRow(row: Row): SourcePluginRecord {
  return {
    id: row.id,
    plugin_id: row.plugin_id,
    version: row.version,
    origin: row.origin === "local" ? "local" : "catalog",
    host: row.host,
    enabled: row.enabled === 1,
    settings: objectJson(row.settings_json) as Record<string, SourcePluginSettingValue>,
    secret_refs: objectJson(row.secret_refs_json) as Record<string, string>,
    cursor: row.cursor,
    health: objectJson(row.health_json),
    gaps: arrayJson(row.gap_json),
    installed_at: row.installed_at,
    updated_at: row.updated_at
  };
}

function objectJson(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function arrayJson(text: string): unknown[] {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
