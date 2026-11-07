import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedReadApiDatabase, READ_AT, insertRequired } from "../../testing/readApiFixture.ts";
import { listPersistedAttention } from "../../domain/attention/persistence.ts";
import { attentionDetails, batchAttentionDetails } from "./commandCenterApi.attentionDetails.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

test("batch Attention details preserve Guardian, target/session and latest-notification semantics without cross-request state", async () => {
  const root = mkdtempSync(join(tmpdir(), "attention-details-batch-")); roots.push(root);
  const db = await seedReadApiDatabase(root, 4, 128, 4), now = new Date("2026-11-07T00:00:00.000Z");
  try {
    const records = listPersistedAttention(db, { now, unbounded: true });
    function compare() {
      const expected = records.map((record) => attentionDetails(db, record, now));
      const batch = batchAttentionDetails(db, records, now);
      expect(records.map((record) => batch.get(record.id))).toEqual(expected);
      return batch;
    }
    compare();
    db.sqlite.run("delete from pi_notification_intents where source_event_id='gate-000004'");
    insertRequired(db, "pi_notification_intents", { id: "latest-gate-notice", idempotency_key: "latest-gate-notice",
      source_event_id: "gate-000001", kind: "pi_action_pending", state: "failed", error: "new_failure",
      created_at: "2026-11-06T00:00:03.000Z", updated_at: READ_AT });
    const changed = compare();
    expect(changed.get("xw:attention:pi_actions:gate-000001")!.notification).toMatchObject({ error: "new_failure", delivery: "failed" });
    expect(changed.get("xw:attention:pi_actions:gate-000004")!.notification).toMatchObject({ delivery: "missing" });
    db.sqlite.run("delete from pi_guardian_alerts where id='alert-000001'");
    db.sqlite.run("delete from pi_actions where id='gate-000004'");
    compare();
  } finally { db.close(); }
});
