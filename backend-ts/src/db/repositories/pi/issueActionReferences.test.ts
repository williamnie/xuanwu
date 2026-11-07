import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedReadApiDatabase, READ_AT } from "../../../testing/readApiFixture.ts";
import { listPiActionsReferencingIssue } from "./actionsActivity.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
test("Work action references retain scalar/array cast, legacy result, malformed JSON and ordering semantics", async () => {
  const dir = mkdtempSync(join(tmpdir(), "work-action-refs-")); roots.push(dir);
  const db = await seedReadApiDatabase(dir, 4);
  try {
    const payloads = [{ issue_id: 1 }, { target_issue_id: "1tail" }, { issue_ids: [2,1] }, { target_issue_ids: { a: 1 } },
      { issue_ids: [[1]] }, { issue_ids: "1" }, { issue_id: [1] }, { unrelated: { issue_id: 1 } }, null, "invalid"];
    for (const [index, payload] of payloads.entries()) {
      db.sqlite.run(`insert into pi_actions(id,issue_id,action_type,status,payload_json,result_json,created_at,updated_at)
        values(?,0,?,'completed',?,?,?,?)`, [
        `variant-${index}`, index % 2 ? "issue.create" : "session.list",
        payload === "invalid" ? payload : JSON.stringify(payload), index === 9 ? '{"id":1}' : '{"id":2}', READ_AT, READ_AT]);
    }
    const payload = "case when json_valid(payload_json) then payload_json else '{}' end";
    const result = "case when json_valid(result_json) then result_json else '{}' end";
    const legacy = db.sqlite.query<{ id: string }, number[]>(`select id from pi_actions where issue_id=?
      or cast(json_extract(${payload},'$.issue_id') as integer)=?
      or cast(json_extract(${payload},'$.target_issue_id') as integer)=?
      or exists(select 1 from json_each(${payload},'$.issue_ids') where cast(value as integer)=?)
      or exists(select 1 from json_each(${payload},'$.target_issue_ids') where cast(value as integer)=?)
      or (action_type in ('issue.create','agent.workflow_request') and (
        cast(json_extract(${result},'$.id') as integer)=? or cast(json_extract(${result},'$.issue_id') as integer)=?))
      order by created_at asc,id asc`).all(1,1,1,1,1,1,1).map((row) => row.id);
    expect(listPiActionsReferencingIssue(db, 1).map((action) => action.id)).toEqual(legacy);
  } finally { db.close(); }
});
