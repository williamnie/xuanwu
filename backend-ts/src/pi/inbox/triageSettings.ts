import type { RunnerDatabase } from "../../db/database.ts";

const KEY = "inbox.enabled";

export function autoTriageEnabled(db: RunnerDatabase): boolean {
  return db.sqlite.query<{ value: string }, [string]>(
    "select value from app_preferences where key=?"
  ).get(KEY)?.value === "true";
}

export function setAutoTriageEnabled(db: RunnerDatabase, enabled: boolean, now: Date): void {
  db.sqlite.run(
    `insert into app_preferences (key, value, updated_at) values (?, ?, ?)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
    [KEY, String(enabled), now.toISOString()]
  );
}
