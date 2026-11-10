/**
 * 插件 directory 命令（personal-agent-experience 10.5）：宿主给一批人的 key，插件查来源平台的通讯录，
 * 每人回一行 `{"type":"person","key":…}`，另回一行 `{"type":"self",…}` 表示用户本人。字段都当不可信文本截短。
 */
import type { PluginHost } from "./localPluginHost.ts";
import { runOneShot, type ActionCommand } from "./pluginActions.ts";

export const DIRECTORY_TIMEOUT_DEFAULT_MS = 120_000;
const DIRECTORY_MAX_KEYS = 20;

export type DirectoryEntry = {
  user_id: string;
  name: string;
  title: string;
  departments: Array<{ id: string; name: string }>;
  manager_user_id: string;
};
export type DirectoryResult = { ok: true; self: DirectoryEntry | null; people: Map<string, DirectoryEntry>; groups?: Map<string, string> } | { ok: false; error: string };

export async function runDirectory(host: PluginHost, spec: ActionCommand, keys: string[], groupKeys: string[] = []): Promise<DirectoryResult> {
  const wanted = new Set(keys.slice(0, DIRECTORY_MAX_KEYS));
  const requestedGroups = new Set(groupKeys.slice(0, DIRECTORY_MAX_KEYS));
  const groups = new Map<string, string>();
  let self: DirectoryEntry | null = null;
  const people = new Map<string, DirectoryEntry>();
  const result = await runOneShot(host, spec, `${JSON.stringify({ keys: [...wanted], ...(requestedGroups.size ? { groups: [...requestedGroups] } : {}) })}\n`, (text) => {
    try {
      const line = JSON.parse(text) as Record<string, unknown>;
      if (line.type === "group" && typeof line.key === "string" && requestedGroups.has(line.key) && typeof line.name === "string" && line.name.trim()) {
        groups.set(line.key, line.name.trim().slice(0, 80));
      } else if (line.type === "self") self = entry(line);
      else if (line.type === "person" && typeof line.key === "string" && wanted.has(line.key)) people.set(line.key, entry(line));
    } catch { /* 不是 JSON 的行忽略 */ }
  });
  if (result.timedOut) return { ok: false, error: `directory timed out after ${spec.timeoutMs}ms` };
  if (result.exit.error) return { ok: false, error: `directory could not start: ${result.exit.error}` };
  if (result.exit.code !== 0 && !self && people.size === 0 && groups.size === 0) {
    return { ok: false, error: result.stderr.trim().split("\n").at(-1) || `directory exited with code ${result.exit.code}` };
  }
  return { ok: true, self, people, groups };
}

function entry(line: Record<string, unknown>): DirectoryEntry {
  const text = (value: unknown, max = 120) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  const departments = Array.isArray(line.departments)
    ? line.departments.slice(0, 8).map((item) => ({ id: text((item as Record<string, unknown>)?.id, 64), name: text((item as Record<string, unknown>)?.name) }))
      .filter((item) => item.id !== "" || item.name !== "")
    : [];
  return { user_id: text(line.user_id, 128), name: text(line.name), title: text(line.title), departments, manager_user_id: text(line.manager_user_id, 128) };
}
