import { expect, test, afterEach, describe } from "bun:test";
import { upsertProjectPiPolicy, createIssueSupervisorEvent } from "../../db/repositories/pi.ts";
import { buildIssueSupervisorRecoveryContext } from "./issueSupervisorContext.ts";
import { latestProviderError } from "./issueSupervisorContextSupport.ts";
import { NOW, fixtureDb, tempRoot, insertProject, insertIssue, insertRun, insertSession, insertEvent, tempRoots } from "./issueSupervisorContextTestFixtures.ts";
import { recordPiRecoveryAttempt } from "../../db/repositories/pi/recoveryAttempts.ts";
import { rm } from "node:fs/promises";

afterEach(async () => {
  while (tempRoots.length > 0) await rm(tempRoots.pop() ?? "", { recursive: true, force: true });
});

describe("PI issue supervisor context builder", () => {
  test("scheduled waits do not invent rate limits and a resumed turn clears old provider errors", () => {
      const wait = { id: 1, issue_id: 967, type: "issue.retry_after_scheduled", created_at: "2026-06-10T07:00:00Z",
        payload: JSON.stringify({ reason: "session_no_recent_progress", retry_after_at: "2026-06-10T07:05:00Z" }) };
      expect(latestProviderError([wait], NOW)).toBeNull();
      const error = { ...wait, type: "issue.log", payload: JSON.stringify({ type: "error", raw_payload: { status_code: 429, retry_after: 600 } }) };
      expect(latestProviderError([error, wait], NOW)?.category).toBe("rate_limit");
      expect(latestProviderError([error, wait, { ...wait, type: "issue.supervisor_resume_followup" }], NOW)).toBeNull();
    });

  test("builds #298 disconnect context with last error, open run, session id, and 6h stale gap", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-workspace-"));
      insertIssue(db, { id: 298, projectID: "runner", title: "Disconnected issue", status: "in_progress", updatedAt: "2026-06-10T02:00:00Z" });
      insertRun(db, { issueID: 298, id: "issue-298-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-298", turnID: "turn-298" });
      insertSession(db, { issueID: 298, projectID: "runner", sessionID: "thread-298", status: "running", updatedAt: "2026-06-10T02:00:00Z" });
      insertEvent(db, { issueID: 298, type: "issue.log", payload: {
        type: "text",
        text: "I inspected the current state and found the narrow failing path."
      }, createdAt: "2026-06-10T01:58:00Z" });
      insertEvent(db, { issueID: 298, type: "issue.log", payload: {
        type: "tool",
        command: "bun test backend-ts/src/pi/supervisor/issueSupervisorContext.test.ts",
        status: "completed"
      }, createdAt: "2026-06-10T01:59:00Z" });
      insertEvent(db, { issueID: 298, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: { error: "Reconnecting... 1/5", api_key: "sk-live-secret", cwd: "/Users/xiaobei/private" }
      }, createdAt: "2026-06-10T02:00:00Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 298, { now: NOW });

      expect(context.issue).toMatchObject({ id: 298, status: "in_progress", attempt_count: 1 });
      expect(context.latest_run).toMatchObject({ id: "issue-298-attempt-1", status: "in_progress", ended_at: "" });
      expect(context.session).toMatchObject({
        provider_session_id: "thread-298",
        run_state: "open",
        status: "disconnected",
        stale_gap_seconds: 21_600
      });
      expect(context.provider_error).toMatchObject({
        category: "stream_disconnect",
        diagnosis_code: "executor_stream_disconnected"
      });
      expect(context.candidates.map((item) => item.diagnosis_code)).toContain("executor_stream_disconnected");
      expect(context.candidates.map((item) => item.diagnosis_code)).not.toContain("session_no_recent_progress");
      expect(context.workspace_snapshot).toMatchObject({
        last_agent_message: "I inspected the current state and found the narrow failing path.",
        last_commands: ["bun test backend-ts/src/pi/supervisor/issueSupervisorContext.test.ts"]
      });
      expect(context.recent_events.flatMap((event) => event.markers)).toEqual(expect.arrayContaining([
        "agent_message",
        "tool_command",
        "verification"
      ]));
      const serialized = JSON.stringify(context);
      expect(serialized).not.toContain("sk-live-secret");
      expect(serialized).not.toContain("/Users/xiaobei/private");
    });

  test("shows 429 wait window and recovery budget", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-rate-limit-"));
      insertIssue(db, { id: 301, projectID: "runner", title: "Rate limited issue", status: "in_progress", updatedAt: "2026-06-10T07:55:00Z" });
      insertRun(db, { issueID: 301, id: "issue-301-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-301", turnID: "turn-301" });
      upsertProjectPiPolicy(db, {
        allowed_supervisor_actions_json: ["issue.retry_after", "session.resume_followup"],
        project_id: "runner",
        supervisor_max_recoveries_per_issue: 3,
        supervisor_max_recoveries_per_project_per_hour: 5
      });
      insertEvent(db, { issueID: 301, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: { status_code: 429, retry_after: 600, error: "too many requests" }
      }, createdAt: "2026-06-10T08:00:00Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 301, { now: NOW });

      expect(context.provider_error).toMatchObject({
        category: "rate_limit",
        status_code: 429,
        retry_after_at: "2026-06-10T08:10:00Z",
        retry_after_seconds: 600
      });
      expect(context.session).toMatchObject({ run_state: "open", status: "unknown" });
      expect(context.policy).toMatchObject({
        budget_remaining: 3,
        project_budget_unlimited: true,
        rate_limit_wait_policy: "respect_retry_after"
      });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "provider_retry_after_waiting",
        wait_until: "2026-06-10T08:10:00Z"
      }));
    });

  test("uses policy cooldown for 429 without retry-after and never emits immediate resume candidate", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-rate-limit-no-window-"));
      insertIssue(db, { id: 304, projectID: "runner", title: "Rate limited without window", status: "in_progress", updatedAt: "2026-06-10T07:55:00Z" });
      insertRun(db, { issueID: 304, id: "issue-304-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-304", turnID: "turn-304" });
      upsertProjectPiPolicy(db, {
        allowed_supervisor_actions_json: ["issue.retry_after", "session.resume_followup"],
        project_id: "runner",
        supervisor_cooldown_seconds: 900
      });
      insertEvent(db, { issueID: 304, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: { status_code: 429, error: "too many requests" }
      }, createdAt: "2026-06-10T08:00:00Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 304, { now: NOW });

      expect(context.provider_error).toMatchObject({
        category: "rate_limit",
        diagnosis_code: "provider_rate_limited",
        status_code: 429
      });
      expect(context.provider_error?.retry_after_at).toBeUndefined();
      expect(context.candidates).toEqual([expect.objectContaining({
        diagnosis_code: "provider_rate_limited",
        wait_until: "2026-06-10T08:15:00Z"
      })]);
    });

  test("classifies 401 and test failures as requires_human_decision without recovery budget spend", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-human-only-"));
      insertIssue(db, { id: 305, projectID: "runner", title: "Auth failed", status: "in_progress", updatedAt: "2026-06-10T07:55:00Z" });
      insertRun(db, { issueID: 305, id: "issue-305-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-305", turnID: "turn-305" });
      insertEvent(db, { issueID: 305, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: "API returned 401 unauthorized"
      }, createdAt: "2026-06-10T07:59:00Z" });
      insertIssue(db, { id: 306, projectID: "runner", title: "Test failed", status: "in_progress", updatedAt: "2026-06-10T07:55:00Z" });
      insertRun(db, { issueID: 306, id: "issue-306-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-306", turnID: "turn-306" });
      insertEvent(db, { issueID: 306, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: "focused test failed: expected status 200"
      }, createdAt: "2026-06-10T07:59:00Z" });

      const authContext = buildIssueSupervisorRecoveryContext(db, 305, { now: NOW });
      const testContext = buildIssueSupervisorRecoveryContext(db, 306, { now: NOW });

      expect(authContext.provider_error).toMatchObject({ category: "auth", diagnosis_code: "requires_human_decision" });
      expect(testContext.provider_error).toMatchObject({ category: "business_failure", diagnosis_code: "requires_human_decision" });
      expect(authContext.candidates).toEqual([expect.objectContaining({ diagnosis_code: "requires_human_decision" })]);
      expect(testContext.candidates).toEqual([expect.objectContaining({ diagnosis_code: "requires_human_decision" })]);
      expect(authContext.recovery_history).toMatchObject({ attempts_24h: 0, budget_remaining: 6 });
      expect(testContext.recovery_history).toMatchObject({ attempts_24h: 0, budget_remaining: 6 });
    });

  test("does not escalate an active Codex turn for an intermediate failed command", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-active-command-failed-"));
      insertIssue(db, { id: 556, projectID: "runner", title: "Verification evidence", status: "in_progress", updatedAt: "2026-06-10T07:59:30Z" });
      insertRun(db, { issueID: 556, id: "issue-556-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-556", turnID: "turn-556" });
      insertSession(db, { issueID: 556, projectID: "runner", sessionID: "thread-556", status: "running", updatedAt: "2026-06-10T07:59:45Z" });
      insertEvent(db, { issueID: 556, type: "issue.log", payload: {
        command: "/bin/zsh -lc \"cd backend-ts && bun test src/pi/verificationEvidence.test.ts\"",
        provider: "codex",
        raw_method: "item/completed",
        status: "failed",
        text: "! command failed: /bin/zsh -lc \"cd backend-ts && bun test src/pi/verificationEvidence.test.ts\"",
        type: "tool"
      }, createdAt: "2026-06-10T07:59:40Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 556, { now: NOW });

      expect(context.session).toMatchObject({ run_state: "open", status: "active" });
      expect(context.provider_error).toBeNull();
      expect(context.candidates).toEqual([]);
    });
  test("marks exhausted candidate after two recoveries without meaningful progress", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-exhausted-"));
      insertIssue(db, { id: 302, projectID: "runner", title: "No progress issue", status: "in_progress", updatedAt: "2026-06-10T07:30:00Z" });
      insertRun(db, { issueID: 302, id: "issue-302-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-302", turnID: "turn-302" });
      for (const actionID of ["resume-1", "resume-2"]) {
        createIssueSupervisorEvent(db, {
          action_id: actionID,
          action_type: "session.resume_followup",
          event_type: "action",
          issue_id: 302,
          project_id: "runner"
        });
        createIssueSupervisorEvent(db, {
          action_id: actionID,
          event_type: "result",
          issue_id: 302,
          payload_json: { outcome: "no_progress" },
          project_id: "runner"
        });
      }
      db.sqlite.run("update issue_supervisor_events set created_at='2026-06-10T07:45:00Z' where issue_id=302");

      const context = buildIssueSupervisorRecoveryContext(db, 302, { now: NOW });

      expect(context.recovery_history).toMatchObject({
        attempts_24h: 0,
        budget_remaining: 6,
        consecutive_no_progress: 2,
        last_outcome: "no_progress"
      });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "session_recovery_exhausted",
        exhausted: true
      }));
    });

  test("reads automatic recovery budget from pi_recovery_attempts instead of attempt_count", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-recovery-budget-"));
      insertIssue(db, { id: 307, projectID: "runner", title: "Budget issue", status: "in_progress", updatedAt: "2026-06-10T07:30:00Z" });
      db.sqlite.run("update issues set attempt_count=99 where id=307");
      insertRun(db, { issueID: 307, id: "issue-307-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-307", turnID: "turn-307" });
      for (const index of [1, 2, 3, 4, 5, 6]) {
        recordPiRecoveryAttempt(db, {
          action_type: "issue.retry",
          budget_window_started_at: "2026-06-10T00:00:00Z",
          created_at: `2026-06-10T07:4${index}:00Z`,
          diagnosis_code: "provider_timeout",
          id: `budget-${index}`,
          idempotency_key: `budget-${index}`,
          issue_id: 307,
          project_id: "runner",
          session_id: "codex:thread-307",
          status: "failed",
          updated_at: `2026-06-10T07:4${index}:00Z`
        });
      }

      const context = buildIssueSupervisorRecoveryContext(db, 307, { now: NOW });

      expect(context.issue).toMatchObject({ attempt_count: 99 });
      expect(context.recovery_history).toMatchObject({
        attempts_24h: 6,
        budget_remaining: 0,
        budget_status: "issue_budget_exhausted"
      });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "recovery_budget_exhausted",
        exhausted: true
      }));
    });

  test("treats an idle session with an open issue run as an immediate recovery candidate", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-idle-session-"));
      insertIssue(db, { id: 404, projectID: "runner", title: "Idle issue", status: "in_progress", updatedAt: "2026-06-10T07:59:30Z" });
      insertRun(db, { issueID: 404, id: "issue-404-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-404", turnID: "turn-404" });
      insertSession(db, { issueID: 404, projectID: "runner", sessionID: "thread-404", status: "idle", updatedAt: "2026-06-10T07:59:30Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 404, { now: NOW, staleAfterSeconds: 300 });

      expect(context.session).toMatchObject({ raw_status: "idle", status: "idle", stale_gap_seconds: 30 });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "session_no_recent_progress",
        reason: "session is idle while issue run remains open"
      }));
    });

  test("proactively watches a running session after fifteen minutes without updates", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-default-stale-session-"));
      insertIssue(db, { id: 414, projectID: "runner", title: "Stale running issue", status: "in_progress", updatedAt: "2026-06-10T07:44:59Z" });
      insertRun(db, { issueID: 414, id: "issue-414-attempt-1", status: "in_progress", endedAt: "", sessionID: "thread-414", turnID: "turn-414" });
      insertSession(db, { issueID: 414, projectID: "runner", sessionID: "thread-414", status: "running", updatedAt: "2026-06-10T07:44:59Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 414, { now: NOW });

      expect(context.session).toMatchObject({ status: "disconnected", stale_gap_seconds: 901 });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "session_no_recent_progress",
        reason: "session has no recent updates"
      }));
    });

  test("does not resume an idle session after its run has already ended", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-ended-idle-session-"));
      insertIssue(db, { id: 415, projectID: "runner", title: "Ended idle issue", status: "in_progress", updatedAt: "2026-06-10T07:30:00Z" });
      insertRun(db, { issueID: 415, id: "issue-415-attempt-1", status: "failed", endedAt: "2026-06-10T07:40:00Z", sessionID: "thread-415", turnID: "turn-415" });
      insertSession(db, { issueID: 415, projectID: "runner", sessionID: "thread-415", status: "idle", updatedAt: "2026-06-10T07:40:00Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 415, { now: NOW });

      expect(context.candidates).not.toContainEqual(expect.objectContaining({
        diagnosis_code: "session_no_recent_progress"
      }));
    });

  test("escalates a deterministic failed executor attempt instead of blindly retrying", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-failed-attempt-"));
      insertIssue(db, { id: 416, projectID: "runner", title: "Failed attempt", status: "failed", updatedAt: "2026-06-10T07:50:00Z" });
      insertRun(db, { issueID: 416, id: "issue-416-attempt-1", status: "failed", endedAt: "2026-06-10T07:50:00Z", sessionID: "thread-416", turnID: "turn-416" });
      insertSession(db, { issueID: 416, projectID: "runner", sessionID: "thread-416", status: "failed", updatedAt: "2026-06-10T07:50:00Z" });
      insertEvent(db, { issueID: 416, type: "issue.log", payload: {
        type: "error",
        provider: "codex",
        raw_payload: "focused test failed: expected status 200"
      }, createdAt: "2026-06-10T07:49:59Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 416, { now: NOW });

      expect(context.provider_error).toMatchObject({ category: "business_failure" });
      expect(context.candidates).toEqual([expect.objectContaining({
        diagnosis_code: "requires_human_decision"
      })]);
    });

  test("reopens diagnosis for a failed issue closed by the legacy invalid Supervisor fallback", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-legacy-invalid-supervisor-"));
      insertIssue(db, {
        id: 417,
        projectID: "runner",
        title: "Legacy false escalation",
        status: "failed",
        updatedAt: "2026-06-10T07:50:00Z"
      });
      insertRun(db, {
        issueID: 417,
        id: "issue-417-attempt-1",
        status: "failed",
        endedAt: "2026-06-10T07:50:00Z",
        sessionID: "thread-417",
        turnID: "turn-417"
      });
      db.sqlite.run("update issues set error=? where id=417", [
        "needs_user: session_no_recent_progress\n" +
        "Xuanwu Supervisor failed to return a valid decision. Check the configured Agent/model/provider and its decision audit before retrying."
      ]);

      const context = buildIssueSupervisorRecoveryContext(db, 417, { now: NOW });

      expect(context.provider_error).toBeNull();
      expect(context.candidates).toEqual([expect.objectContaining({
        diagnosis_code: "session_no_recent_progress",
        evidence_refs: ["issue", "supervisor_decision_failed"]
      })]);
    });

  test("surfaces deferred provider infra failures as PI recovery candidates", async () => {
      const db = await fixtureDb();
      insertProject(db, "runner", await tempRoot("runner-deferred-provider-"));
      insertIssue(db, { id: 405, projectID: "runner", title: "Deferred provider", status: "in_progress", updatedAt: "2026-06-10T07:59:30Z" });
      insertRun(db, { issueID: 405, id: "issue-405-attempt-1", status: "in_progress", endedAt: "", provider: "claude", sessionID: "thread-405", turnID: "turn-405" });
      insertSession(db, { issueID: 405, projectID: "runner", provider: "claude", sessionID: "thread-405", status: "running", updatedAt: "2026-06-10T07:59:30Z" });
      insertEvent(db, { issueID: 405, type: "issue.provider_deferred", payload: {
        error: "Claude Code run timed out after 10000ms",
        provider: "claude",
        reason: "provider_infra_transient"
      }, createdAt: "2026-06-10T07:59:45Z" });

      const context = buildIssueSupervisorRecoveryContext(db, 405, { now: NOW });

      expect(context.provider_error).toMatchObject({
        category: "network",
        diagnosis_code: "provider_transient_network_error",
        provider: "claude",
        raw_summary: "Claude Code run timed out after 10000ms"
      });
      expect(context.candidates).toContainEqual(expect.objectContaining({
        diagnosis_code: "provider_transient_network_error",
        evidence_refs: ["provider_error"]
      }));
    });
});
