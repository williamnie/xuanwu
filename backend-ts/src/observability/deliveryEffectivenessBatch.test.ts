import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { READ_AT, insertRequired, seedReadApiDatabase } from "../testing/readApiFixture.ts";
import { loadDeliveryFacts } from "./deliveryEffectivenessBatch.ts";
import { workFacts } from "./deliveryEffectivenessFacts.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
test("batched delivery facts exactly match the original bounded per-Work reads and index order", async () => {
  const root = mkdtempSync(join(tmpdir(), "delivery-batch-")); roots.push(root);
  const db = await seedReadApiDatabase(root, 3);
  try {
    for (let index = 0; index < 70; index++) {
      const at = new Date(Date.parse(READ_AT) + (70 - index)*1000).toISOString();
      insertRequired(db, "pi_approval_requests", { approval_id: `approval-${index}`, project_id: "read", issue_id: 1,
        provider: "codex", session_id: `session-${index}`, provider_approval_id: `provider-${index}`,
        status: index % 2 ? "resolved" : "pending", created_at: at, resolved_at: index % 2 ? at : "" });
      insertRequired(db, "pi_notification_intents", { id: `notice-${index}`, project_id: "read", issue_id: 1,
        idempotency_key: `notice-${index}`, kind: index % 2 ? "notice" : "needs_user", state: index % 3 ? "pending" : "sent",
        requires_user: index % 2, created_at: at, updated_at: at });
      insertRequired(db, "pi_recovery_attempts", { id: `recovery-${index}`, project_id: "read", issue_id: 1,
        idempotency_key: `recovery-${index}`, action_type: index % 2 ? "retry" : "diagnose",
        status: index % 3 ? "no_progress" : "failed", created_at: at, updated_at: at });
    }
    const data = loadDeliveryFacts(db, [1,2,3]);
    for (const id of [1,2,3]) {
      const candidate = { id, project_id: "read", task_type: "engineering_task", status: "done" };
      const latest = data.get(id)!.runs[0]!;
      expect(workFacts(db, candidate, latest, data.get(id))).toEqual(workFacts(db, candidate, latest));
    }
    const columns = db.sqlite.query<{ name: string }, []>("pragma table_info(run_attempts)").all().map((column) => column.name);
    for (let sequence = 2; sequence <= 66; sequence++) {
      db.sqlite.run(`insert into run_attempts(${columns.join(",")}) select ${columns.map((column) =>
        column === "attempt_id" || column === "sequence" || column === "provider_invocation_ref" ? "?" : column).join(",")}
        from run_attempts where issue_run_id='read-1-2' and sequence=1`, columns.flatMap<string | number>((column) =>
          (column === "attempt_id" || column === "provider_invocation_ref") ? [`xw:run:issue_runs:read-1-2~attempt:${sequence}`] : column === "sequence" ? [sequence] : []));
    }
    for (const missingLatest of [false, true]) {
      if (missingLatest) db.sqlite.run("delete from run_attempts where issue_run_id='read-1-2'");
      const batch = loadDeliveryFacts(db, [1]), latest = batch.get(1)!.runs[0]!;
      const candidate = { id: 1, project_id: "read", task_type: "engineering_task", status: "done" };
      expect(workFacts(db, candidate, latest, batch.get(1))).toEqual(workFacts(db, candidate, latest));
    }
  } finally { db.close(); }
});
