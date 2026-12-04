/**
 * ADR-XW-0103 §7.4：强设定的读写。绑定「谁 + 哪类消息 + 项目」，同一范围只有一条生效。
 * 写入只认用户：`standing.test.ts` 检查调用方，分拣、记忆、插件都不能写。
 */
import type { RunnerDatabase } from "../../database.ts";
import { cleanString } from "../../../util/values.ts";

export const STANDING_MODES = ["auto", "ask", "ignore"] as const;
export type StandingMode = typeof STANDING_MODES[number];
export type StandingInstruction = {
  id: number; person_key: string; person_name: string; message_kind: string; project_id: string; action_label: string;
  mode: StandingMode; user_words: string; active: boolean; uses: number; last_used_at: string; updated_by: string; created_at: string; updated_at: string;
};
export type StandingInput = Pick<StandingInstruction, "person_key" | "person_name" | "message_kind" | "project_id" | "action_label" | "mode" | "user_words">;

export function listStandingInstructions(db: RunnerDatabase): StandingInstruction[] {
  return db.sqlite.query<Record<string, unknown>, []>("select * from standing_instructions where active=1 order by updated_at desc, id desc").all().map(mapRow);
}

export function getStandingInstruction(db: RunnerDatabase, id: number): StandingInstruction | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from standing_instructions where id=?").get(id);
  return row ? mapRow(row) : null;
}

/** 说到项目的优先于不分项目的。 */
export function findStandingInstruction(db: RunnerDatabase, personKey: string, kind: string, projectId: string): StandingInstruction | null {
  if (!personKey) return null;
  const rows = db.sqlite.query<Record<string, unknown>, [string, string]>(
    "select * from standing_instructions where active=1 and person_key=? and message_kind=? order by project_id desc, id desc"
  ).all(personKey, kind).map(mapRow);
  const scoped = rows.filter((row) => row.project_id !== "");
  // 这次没认出项目时，只有一条按项目的设定才用它；有几条就分不清是哪个。
  const byProject = projectId ? scoped.find((row) => row.project_id === projectId) : scoped.length === 1 ? scoped[0] : undefined;
  return byProject ?? rows.find((row) => row.project_id === "") ?? null;
}

export function saveStandingInstruction(db: RunnerDatabase, input: StandingInput, actor: string, now = new Date()): StandingInstruction {
  const by = requireUser(actor), at = now.toISOString();
  if (!cleanString(input.person_key) || !cleanString(input.message_kind)) throw new Error("standing instruction requires person and message kind");
  if (input.mode !== "ignore" && !cleanString(input.action_label)) throw new Error("standing instruction requires an action");
  return db.transaction(() => {
    db.sqlite.run("update standing_instructions set active=0, updated_by=?, updated_at=? where active=1 and person_key=? and message_kind=? and project_id=?",
      [by, at, input.person_key, input.message_kind, input.project_id]);
    const row = db.sqlite.query<{ id: number }, string[]>(
      `insert into standing_instructions (person_key, person_name, message_kind, project_id, action_label, mode, user_words, updated_by, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`
    ).get(input.person_key, input.person_name, input.message_kind, input.project_id, input.action_label.slice(0, 80), input.mode, input.user_words.slice(0, 500), by, at, at)!;
    return getStandingInstruction(db, row.id)!;
  }).immediate();
}

export function changeStandingInstruction(db: RunnerDatabase, id: number, change: { mode: StandingMode } | { revoke: true }, actor: string, now = new Date()): StandingInstruction | null {
  const by = requireUser(actor);
  const current = getStandingInstruction(db, id);
  if (!current?.active) return null;
  if ("mode" in change && change.mode !== "ignore" && !current.action_label) throw new Error("standing instruction requires an action");
  db.sqlite.run("update standing_instructions set mode=?, active=?, updated_by=?, updated_at=? where id=?",
    ["mode" in change ? change.mode : current.mode, "mode" in change ? 1 : 0, by, now.toISOString(), id]);
  return getStandingInstruction(db, id);
}

/** 用到一次（系统行为，不改设定本身）。 */
export function markStandingUsed(db: RunnerDatabase, id: number, now = new Date()): void {
  db.sqlite.run("update standing_instructions set uses=uses+1, last_used_at=? where id=?", [now.toISOString(), id]);
}

function requireUser(actor: string): string {
  const value = cleanString(actor).slice(0, 80);
  if (!value || /^(autonomy|inbox_autonomy|standing|system|pi|gate|source_policy|triage)(:|$)/i.test(value)) throw new Error("standing instructions can only be changed by the user");
  return value;
}

function mapRow(row: Record<string, unknown>): StandingInstruction {
  return { ...(row as unknown as StandingInstruction), id: Number(row.id), uses: Number(row.uses), active: Number(row.active) === 1 };
}
