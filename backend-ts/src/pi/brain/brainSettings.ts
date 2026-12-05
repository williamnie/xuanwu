/**
 * R 系列的开关（app_preferences）。没有这一行时取默认值。
 */
import type { RunnerDatabase } from "../../db/database.ts";

export const WORLD_DIGEST_PREFERENCE_KEY = "pi.brain.world_digest";

function preference(db: RunnerDatabase, key: string): string {
  try {
    const row = db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(key);
    return typeof row?.value === "string" ? row.value.trim() : "";
  } catch { return ""; }
}

/** R3：主回合是否带现状摘要。只有值为 "off" 时关闭。 */
export function worldDigestEnabled(db: RunnerDatabase): boolean {
  return preference(db, WORLD_DIGEST_PREFERENCE_KEY) !== "off";
}


