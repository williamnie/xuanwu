import type { RunnerDatabase } from "../database.ts";
import { emptyFields, normalizeFields, type ProfileFields } from "../../pi/projectProfile/profileFields.ts";

/** TD-10 第 6 节：project_profiles 的读写。 */
export type ProjectProfileRecord = {
  project_id: string;
  fields: ProfileFields;
  revision: number;
  drafted_at: string;
  draft_model: string;
  draft_notes: string[];
  created_at: string;
  updated_at: string;
};

export function getProjectProfile(db: RunnerDatabase, projectId: string): ProjectProfileRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [string]>("select * from project_profiles where project_id=?").get(projectId);
  return row ? mapRow(row) : null;
}

export function listProjectProfiles(db: RunnerDatabase): ProjectProfileRecord[] {
  return db.sqlite.query<Record<string, unknown>, []>("select * from project_profiles order by project_id").all().map(mapRow);
}

/** 没有名片时返回一张空名片（revision 0，不落库）。 */
export function getOrEmptyProjectProfile(db: RunnerDatabase, projectId: string): ProjectProfileRecord {
  return getProjectProfile(db, projectId) ?? {
    project_id: projectId, fields: emptyFields(), revision: 0, drafted_at: "", draft_model: "", draft_notes: [], created_at: "", updated_at: ""
  };
}

export function saveProjectProfile(
  db: RunnerDatabase, projectId: string, patch: { fields: ProfileFields; drafted_at?: string; draft_model?: string; draft_notes?: string[] },
  timestamp = new Date()
): ProjectProfileRecord {
  const now = timestamp.toISOString();
  const current = getProjectProfile(db, projectId);
  db.sqlite.run(
    `insert into project_profiles (project_id, fields_json, revision, drafted_at, draft_model, draft_notes_json, created_at, updated_at)
     values (?, ?, 1, ?, ?, ?, ?, ?)
     on conflict(project_id) do update set fields_json=excluded.fields_json, revision=project_profiles.revision + 1,
       drafted_at=excluded.drafted_at, draft_model=excluded.draft_model, draft_notes_json=excluded.draft_notes_json, updated_at=excluded.updated_at`,
    [projectId, JSON.stringify(patch.fields), patch.drafted_at ?? current?.drafted_at ?? "", patch.draft_model ?? current?.draft_model ?? "",
      JSON.stringify(patch.draft_notes ?? current?.draft_notes ?? []), now, now]
  );
  return getProjectProfile(db, projectId)!;
}

export function deleteProjectProfile(db: RunnerDatabase, projectId: string): void {
  db.sqlite.run("delete from project_profiles where project_id=?", [projectId]);
}

function mapRow(row: Record<string, unknown>): ProjectProfileRecord {
  let fields: unknown = {};
  let notes: unknown = [];
  try { fields = JSON.parse(String(row.fields_json || "{}")); } catch { fields = {}; }
  try { notes = JSON.parse(String(row.draft_notes_json || "[]")); } catch { notes = []; }
  return {
    project_id: String(row.project_id),
    fields: normalizeFields(fields),
    revision: Number(row.revision ?? 1),
    drafted_at: String(row.drafted_at ?? ""),
    draft_model: String(row.draft_model ?? ""),
    draft_notes: Array.isArray(notes) ? notes.map(String) : [],
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? "")
  };
}
