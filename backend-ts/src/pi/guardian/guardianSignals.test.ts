import { describe, expect, test } from "bun:test";
import { listPiGuardianEvents } from "../../db/repositories/pi.ts";
import { guardianSignalsFromSupervisorCandidates, writeGuardianSignals } from "./guardianSignals.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const openFixtureDatabase = useTestDatabase();
const NOW = new Date("2026-06-18T02:00:00Z");

describe("Guardian signals", () => {

  test("writes supervisor candidates with deterministic classification", async () => {
    const db = await openFixtureDatabase();
    const signals = guardianSignalsFromSupervisorCandidates([{
      budget_remaining: 2,
      diagnosis_code: "requires_human_decision",
      evidence_refs: ["provider_error"],
      issue_id: 42,
      project_id: "demo",
      provider_error_category: "auth",
      provider_session_id: "thread-42",
      ready: true,
      reason: "API returned 401 unauthorized",
      run_id: "run-42",
      stale_gap_seconds: 600,
      wait_until: ""
    }], { heartbeatID: "hb-1", now: NOW, projectID: "demo" });
    writeGuardianSignals(db, signals);

    const [event] = listPiGuardianEvents(db, { projectId: "demo" });
    expect(event).toMatchObject({
      event_type: "guardian.supervisor.candidate",
      issue_id: 42,
      severity: "actionable"
    });
    expect(JSON.parse(event?.normalized_payload_json ?? "{}")).toMatchObject({
      classification: { failure_class: "needs_context", severity: "actionable" },
      diagnosis_code: "requires_human_decision",
      provider_error_category: "auth",
      signal_type: "supervisor.candidate"
    });
  });
});
