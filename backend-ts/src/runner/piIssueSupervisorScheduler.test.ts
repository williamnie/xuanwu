import { expect, test, describe } from "bun:test";
import { listIssueSupervisorEvents, listPiActions, listPiGuardianEvents, upsertProjectPiPolicy, createIssueSupervisorEvent, listPiGuardianAlerts } from "../db/repositories/pi.ts";
import { listIssueEvents } from "../db/repositories/issueEvents.ts";
import { recordPiRecoveryAttempt } from "../db/repositories/pi/recoveryAttempts.ts";
import type { ExecutorProvider } from "../providers/types.ts";
import { failedRecoveryHeld, runPiIssueSupervisorSchedulerOnce } from "./piIssueSupervisorScheduler.ts";
import { NOW, fixtureDb, tempRoot, insertProject, insertRunningIssue, insertIssueEvent, validDecision, noopDecision, resumeDecision, needsUserDecision, SupervisorProvider, stateRepairDecision } from "./piIssueSupervisorSchedulerTestFixtures.ts";
import { listNotifications } from "../db/repositories/notifications.ts";

describe("PI issue supervisor scheduler", () => {
  test("completion during PI reasoning invalidates a pending needs-user escalation", async () => {
    const db = await fixtureDb();
    insertProject(db, "demo", await tempRoot("supervisor-decision-race-"));
    insertRunningIssue(db, { issueID: 494, projectID: "demo", threadID: "thread-494", turnID: "turn-494", sessionUpdatedAt: "2026-06-10T07:00:00Z" });
    let status = "interrupted";
    const provider: ExecutorProvider = { id: "codex", capabilities: ["sessions"], run: async () => ({ runId: "unused" }),
      listSessionTurns: async () => ({ data: [{ id: "turn-494", status, items: [] }] }) };
    await runPiIssueSupervisorSchedulerOnce({ database: db, now: NOW, providers: { codex: provider },
      runDecision: async () => { status = "completed"; return validDecision(needsUserDecision("No progress")); } });
    expect(listPiActions(db, { issueId: 494 })).toEqual([]);
    expect(db.sqlite.query("select status from issue_runs where issue_id=494").get()).toEqual({ status: "succeeded" });
  });

  test("reconciles the completed native turn before an exhausted budget can escalate", async () => {
    const db = await fixtureDb();
    insertProject(db, "demo", await tempRoot("supervisor-completed-native-"));
    insertRunningIssue(db, { issueID: 496, projectID: "demo", threadID: "thread-496", turnID: "turn-496", sessionUpdatedAt: "2026-06-10T07:00:00Z" });
    for (let index = 0; index < 6; index++) recordPiRecoveryAttempt(db, {
      id: `exhausted-${index}`, idempotency_key: `exhausted-${index}`, issue_id: 496, project_id: "demo",
      action_type: "issue.retry", diagnosis_code: "session_no_recent_progress", status: "executing",
      budget_window_started_at: "2026-06-10T07:00:00Z", created_at: "2026-06-10T07:00:00Z"
    });
    let reads = 0;
    const provider: ExecutorProvider = {
      id: "codex", capabilities: ["sessions"], run: async () => { throw new Error("must not start"); },
      async listSessionTurns(_id, options) {
        reads++;
        expect(options).toEqual({ limit: 1, itemsView: "full", sortDirection: "desc" });
        return { data: [{ id: "turn-496", status: "completed", items: [
          { id: "result", type: "agentMessage", phase: "final_answer", text: "33 tests passed.\nRUNNER_OUTCOME: completed" }
        ] }] };
      }
    };
    const input = { database: db, now: NOW, providers: { codex: provider }, runDecision: async () => { throw new Error("must request acceptance instead of recovery"); } };
    await runPiIssueSupervisorSchedulerOnce(input);
    await runPiIssueSupervisorSchedulerOnce(input);
    expect(reads).toBe(1);
    expect(db.sqlite.query("select status from issues where id=496").get()).toEqual({ status: "in_progress" });
    expect(db.sqlite.query("select status from issue_runs where issue_id=496").get()).toEqual({ status: "succeeded" });
    expect(listIssueEvents(db, 496).filter((event) => event.type === "issue.pi_acceptance_requested.v1")).toHaveLength(1);
    expect(listPiActions(db, { issueId: 496 })).toEqual([]);
  });

  test("a live native turn and a newer turn are never blindly resumed", async () => {
    const db = await fixtureDb();
    insertProject(db, "demo", await tempRoot("supervisor-live-native-"));
    insertRunningIssue(db, { issueID: 495, projectID: "demo", threadID: "thread-495", turnID: "turn-495", sessionUpdatedAt: "2026-06-10T07:00:00Z" });
    const provider: ExecutorProvider = { id: "codex", capabilities: ["sessions"], run: async () => ({ runId: "unused" }),
      listSessionTurns: async () => ({ data: [{ id: "turn-495", status: "inProgress", items: [] }] }) };
    const input = { database: db, now: NOW, providers: { codex: provider }, runDecision: async () => { throw new Error("must not resume"); } };
    expect((await runPiIssueSupervisorSchedulerOnce(input)).decisions).toBe(0);
    provider.listSessionTurns = async () => ({ data: [{ id: "newer-turn", status: "completed", items: [] }] });
    expect((await runPiIssueSupervisorSchedulerOnce(input)).decisions).toBe(0);
    provider.listSessionTurns = async () => { throw new Error("transport disconnected"); };
    expect((await runPiIssueSupervisorSchedulerOnce(input)).decisions).toBe(0);
    expect(db.sqlite.query("select status from issue_runs where issue_id=495").get()).toEqual({ status: "in_progress" });
  });

  test("uses the five-minute scheduler stale threshold when no override is provided", async () => {
    const db = await fixtureDb();
    let calls = 0;
    insertProject(db, "demo", await tempRoot("supervisor-default-stale-project-"));
    insertRunningIssue(db, {
      issueID: 497,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:54:00Z",
      threadID: "thread-497",
      turnID: "turn-497"
    });

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision: async () => {
        calls += 1;
        return validDecision(noopDecision());
      }
    });

    expect(result).toMatchObject({ decisions: 1, failed: 0, scanned: 1, signaled: 1 });
    expect(calls).toBe(1);
    expect(listIssueSupervisorEvents(db, { issueId: 497 }))
      .toContainEqual(expect.objectContaining({
        diagnosis_code: "session_no_recent_progress",
        event_type: "signal"
      }));
  });

  test("invokes PI for a dispatchable watchdog signal instead of stopping at a hardcoded candidate", async () => {
    const db = await fixtureDb();
    let calls = 0;
    insertProject(db, "demo", await tempRoot("supervisor-watchdog-project-"));
    insertRunningIssue(db, {
      issueID: 498,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-498",
      turnID: "turn-498"
    });
    insertIssueEvent(db, 498, { raw_payload: "stream disconnected before completion", type: "error" }, "2026-06-10T07:45:05Z");

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision: async () => {
        calls += 1;
        return validDecision(noopDecision());
      },
      staleAfterSeconds: 300
    });

    expect(result).toMatchObject({ decisions: 1, failed: 0, scanned: 1, signaled: 1, skipped: 0 });
    expect(calls).toBe(1);
    expect(listIssueSupervisorEvents(db, { issueId: 498 }).map((event) => event.event_type))
      .toEqual(["signal", "decision", "action", "result"]);
    expect(listPiActions(db, { issueId: 498 })).toContainEqual(expect.objectContaining({
      action_type: "issue.supervisor_decision",
      status: "completed"
    }));
    expect(listPiGuardianEvents(db, { projectId: "demo" })).toEqual([]);
  });

  test("applies the valid PI decision through Action Gate and executor provider", async () => {
    const db = await fixtureDb();
    const provider = new SupervisorProvider();
    insertProject(db, "demo", await tempRoot("supervisor-autonomous-project-"));
    upsertProjectPiPolicy(db, {
      allowed_supervisor_actions_json: ["session.resume_followup"],
      project_id: "demo"
    });
    insertRunningIssue(db, {
      issueID: 500,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-500",
      turnID: "turn-500"
    });
    insertIssueEvent(db, 500, { raw_payload: "stream disconnected before completion", type: "error" }, "2026-06-10T07:45:05Z");

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      providers: { codex: provider },
      runDecision: async () => validDecision(resumeDecision()),
      staleAfterSeconds: 300
    });

    expect(result).toMatchObject({ decisions: 1, failed: 0, signaled: 1 });
    expect(provider.calls).toEqual([{
      prompt: "Inspect current state and continue safely.\n\nXuanwu Run ID: issue-500-attempt-1",
      sessionId: "thread-500"
    }]);
    expect(listPiActions(db, { issueId: 500 })).toContainEqual(expect.objectContaining({
      action_type: "session.resume_followup",
      gate_decision: "execute",
      status: "completed"
    }));
    expect(listPiGuardianEvents(db, { projectId: "demo" })).toEqual([]);
  });
  test("lets PI choose the current state-manager repair for a completed Session with an open Run", async () => {
    const db = await fixtureDb();
    insertProject(db, "demo", await tempRoot("supervisor-state-repair-project-"));
    upsertProjectPiPolicy(db, {
      allowed_supervisor_actions_json: ["issue.state_repair"],
      project_id: "demo"
    });
    insertRunningIssue(db, {
      issueID: 512,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-512",
      turnID: "turn-512"
    });
    db.sqlite.run("update agent_sessions set status='completed' where session_key='codex:thread-512'");

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision: async (context) => {
        expect(context.state_diagnostics).toEqual([
          expect.objectContaining({
            code: "in_progress_session_ended",
            recommended_actions: [
              expect.objectContaining({
                operation: "request_pi_decision"
              })
            ]
          })
        ]);
        return validDecision(stateRepairDecision());
      },
      staleAfterSeconds: 300
    });

    expect(result).toMatchObject({ decisions: 1, failed: 0, signaled: 1 });
    expect(db.sqlite.query<{ status: string }, [number]>(
      "select status from issues where id=?"
    ).get(512)).toEqual({ status: "in_progress" });
    expect(db.sqlite.query<{ ended_at: string; status: string }, [number]>(
      "select status, ended_at from issue_runs where issue_id=?"
    ).get(512)).toMatchObject({ status: "succeeded", ended_at: expect.any(String) });
    expect(listIssueEvents(db, 512, { types: ["issue.pi_acceptance_requested.v1"] })).toHaveLength(1);
    expect(listPiActions(db, { issueId: 512 })).toContainEqual(expect.objectContaining({
      action_type: "issue.state_repair",
      gate_decision: "execute",
      status: "completed"
    }));
    expect(listIssueSupervisorEvents(db, { issueId: 512 }).map((event) => event.event_type))
      .toEqual(["signal", "decision", "action", "result"]);
  });

  test("keeps issue lifecycle unchanged when PI output is invalid", async () => {
    const db = await fixtureDb();
    insertProject(db, "demo", await tempRoot("supervisor-invalid-project-"));
    upsertProjectPiPolicy(db, {
      allowed_supervisor_actions_json: ["needs_user.escalate"],
      project_id: "demo"
    });
    insertRunningIssue(db, {
      issueID: 501,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-501",
      turnID: "turn-501"
    });
    insertIssueEvent(db, 501, { raw_payload: "stream disconnected before completion", type: "error" }, "2026-06-10T07:45:05Z");
    const alarm = needsUserDecision("PI Supervisor returned invalid JSON.");

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision: async () => ({
        decision: alarm,
        error: "invalid supervisor decision JSON",
        raw_text: "not json",
        valid: false
      }),
      staleAfterSeconds: 300
    });

    expect(result).toMatchObject({ decisions: 1, failed: 1, signaled: 1 });
    expect(listPiActions(db, { issueId: 501 })).toEqual([]);
    expect(db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(501))
      .toEqual({ status: "in_progress" });
  });

  test("cooldowns an audited invalid decision before asking PI again", async () => {
    const db = await fixtureDb();
    let calls = 0;
    insertProject(db, "demo", await tempRoot("supervisor-invalid-cooldown-project-"));
    upsertProjectPiPolicy(db, {
      project_id: "demo",
      supervisor_cooldown_seconds: 300
    });
    insertRunningIssue(db, {
      issueID: 507,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-507",
      turnID: "turn-507"
    });
    insertIssueEvent(db, 507, { raw_payload: "stream disconnected before completion", type: "error" }, "2026-06-10T07:45:05Z");
    createIssueSupervisorEvent(db, {
      decision: "noop",
      diagnosis_code: "executor_stream_disconnected",
      event_type: "decision_failed",
      issue_id: 507,
      project_id: "demo",
      created_at: "2026-06-10T07:59:00Z"
    });
    db.sqlite.run(
      "update issue_supervisor_events set created_at=? where issue_id=? and event_type='decision_failed'",
      ["2026-06-10T07:59:00Z", 507]
    );
    const runDecision = async () => {
      calls += 1;
      return validDecision(noopDecision());
    };

    const cooling = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision,
      staleAfterSeconds: 300
    });
    const due = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: new Date("2026-06-10T08:04:01Z"),
      runDecision,
      staleAfterSeconds: 300
    });

    expect(cooling).toMatchObject({ decisions: 0, skipped: 1 });
    expect(due).toMatchObject({ decisions: 1, signaled: 1 });
    expect(calls).toBe(1);
  });

  test("never converts repeated PI runtime errors into a deterministic Issue failure", async () => {
    const db = await fixtureDb();
    let calls = 0;
    insertProject(db, "demo", await tempRoot("supervisor-invalid-budget-project-"));
    insertRunningIssue(db, {
      issueID: 513,
      projectID: "demo",
      sessionUpdatedAt: "2026-06-10T07:45:00Z",
      threadID: "thread-513",
      turnID: "turn-513"
    });
    db.sqlite.run("update agent_sessions set status='completed' where session_key='codex:thread-513'");
    for (const createdAt of ["2026-06-10T07:48:00Z", "2026-06-10T07:54:00Z"]) {
      createIssueSupervisorEvent(db, {
        decision: "noop",
        diagnosis_code: "session_no_recent_progress",
        event_type: "decision_failed",
        issue_id: 513,
        project_id: "demo",
        created_at: createdAt
      });
    }

    const result = await runPiIssueSupervisorSchedulerOnce({
      database: db,
      now: NOW,
      runDecision: async () => {
        calls += 1;
        return validDecision(noopDecision());
      },
      staleAfterSeconds: 300
    });
    expect(result).toMatchObject({ decisions: 1, failed: 0, signaled: 1 });
    expect(calls).toBe(1);
    expect(db.sqlite.query<{ status: string }, [number]>(
      "select status from issues where id=?"
    ).get(513)).toEqual({ status: "in_progress" });
    expect(listPiGuardianAlerts(db, { projectId: "demo", status: "open" })).toEqual([]);
    expect(listNotifications(db, { projectID: "demo" })).toEqual([]);
    expect(listIssueSupervisorEvents(db, { issueId: 513 }).map((event) => event.event_type))
      .toEqual(["decision_failed", "decision_failed", "decision_failed", "signal", "decision", "action", "result"]);
  });
});

test("repeated recovery failures wait longer each time instead of looping", () => {
  const at = Date.parse("2026-12-04T08:00:00Z");
  const failed = (secondsAgo: number, outcome = "failed") => ({
    event_type: "result", payload_json: JSON.stringify({ outcome }), created_at: new Date(at - secondsAgo * 1000).toISOString()
  });
  const held = (...events: ReturnType<typeof failed>[]) =>
    failedRecoveryHeld(events as never, { context: { policy: { cooldown_seconds: 300 } } } as never, new Date(at));
  expect(held(failed(10))).toBe(false);
  expect(held(failed(60), failed(10))).toBe(true);
  expect(held(failed(900), failed(301))).toBe(false);
  expect(held(failed(2000), failed(900), failed(301))).toBe(true);
  expect(held(failed(60), failed(30, "progress"), failed(10))).toBe(false);
  expect(held(...Array.from({ length: 30 }, () => failed(3601)))).toBe(false);
});
