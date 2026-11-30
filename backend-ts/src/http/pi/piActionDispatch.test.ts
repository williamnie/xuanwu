import { expect, test, describe } from "bun:test";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { createPiAction, getPiIssueCompletionWatch, listIssueSupervisorEvents } from "../../db/repositories/pi.ts";
import { createHumanReviewRequest, readIssueDecisionProjection } from "../../domain/review/humanReview.ts";
import { dispatchPiAction } from "./piActionDispatch.ts";
import { isProjectLoopActive } from "../../runner/projectLoopManager.ts";
import { createTestFixture } from "./piActionDispatch.testFixture.ts";
import { getAgentSession } from "../../db/repositories/agentSessions.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { getIssueAsWork } from "../../domain/work/issueAdapter.ts";
import { resolvePiNotificationPreference } from "../../pi/notifications/notificationPreferenceResolver.ts";

const fixture = createTestFixture();
const { fixtureDb, NO_AUTO_RUN_SETTLE_MS, insertProject, insertIssue, SupervisorProvider, waitUntil, insertIssueRunSession } = fixture;

describe("PI action dispatcher supervisor actions", () => {
  test("issue.enqueue starts only auto-run project loop after approval dispatch", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      insertProject(db, "manual-demo", { autoRun: 0, provider: provider.id });
      insertProject(db, "auto-demo", { autoRun: 1, provider: provider.id });
      insertIssue(db, { issueID: 411, projectID: "manual-demo", status: "triage" });
      insertIssue(db, { issueID: 410, projectID: "auto-demo", status: "triage" });
      const manualAction = createPiAction(db, {
        action_type: "issue.enqueue",
        id: "enqueue-manual-action",
        issue_id: 411,
        payload_json: JSON.stringify({ issue_id: 411 }),
        project_id: "manual-demo",
        status: "approved"
      });
      const autoAction = createPiAction(db, {
        action_type: "issue.enqueue",
        id: "enqueue-auto-action",
        issue_id: 410,
        payload_json: JSON.stringify({ issue_id: 410 }),
        project_id: "auto-demo",
        status: "approved"
      });

      await dispatchPiAction({ database: db, providers: { codex: provider } }, manualAction);
      await Bun.sleep(NO_AUTO_RUN_SETTLE_MS);

      expect(provider.inputs).toEqual([]);
      expect(getIssue(db, 411)).toMatchObject({ status: "todo" });
      await dispatchPiAction({ database: db, providers: { codex: provider } }, autoAction);

      await waitUntil(() => provider.inputs.length > 0);
      expect(provider.inputs[0]).toMatchObject({ issueId: 410, projectId: "auto-demo" });
      expect(getIssue(db, 410)).toMatchObject({ status: "in_progress" });
      await waitUntil(() => !isProjectLoopActive("auto-demo"));
    });

  test("issue.enqueue can force kick the project loop for Runner Chat dispatch", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      const kickedProjects: string[] = [];
      insertProject(db, "manual-demo", { autoRun: 0, provider: provider.id });
      insertIssue(db, { issueID: 386, projectID: "manual-demo", status: "triage" });
      const action = createPiAction(db, {
        action_type: "issue.enqueue",
        id: "enqueue-runner-chat-action",
        issue_id: 386,
        payload_json: JSON.stringify({ issue_id: 386 }),
        project_id: "manual-demo",
        source: "runner_chat",
        status: "approved"
      });

      await dispatchPiAction({
        database: db,
        providers: { codex: provider },
        startProjectLoop: (_runtime, projectID) => kickedProjects.push(projectID)
      }, action);

      expect(getIssue(db, 386)).toMatchObject({ status: "todo" });
      expect(kickedProjects).toEqual(["manual-demo"]);
      expect(provider.inputs).toEqual([]);
    });

  test("issue.cancel dispatch cancels every explicit issue in one project", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      insertIssue(db, { issueID: 812, projectID: "demo", status: "triage" });
      insertIssue(db, { issueID: 813, projectID: "demo", status: "triage" });
      insertIssue(db, { issueID: 814, projectID: "demo", status: "triage" });
      const action = createPiAction(db, {
        action_type: "issue.cancel",
        id: "cancel-explicit-batch",
        payload_json: JSON.stringify({ issue_ids: [812, 813, 814] }),
        project_id: "demo",
        status: "approved"
      });

      const result = await dispatchPiAction({ database: db }, action);

      expect(result).toMatchObject({
        accepted: 3,
        project_id: "demo",
        requested_status: "cancelled",
        status: "completed"
      });
      expect([812, 813, 814].map((id) => getIssue(db, id)?.status)).toEqual([
        "cancelled", "cancelled", "cancelled"
      ]);
    });

  test("issue.status_update dispatch applies a canonical batch transition", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      insertIssue(db, { issueID: 815, projectID: "demo", status: "triage" });
      insertIssue(db, { issueID: 816, projectID: "demo", status: "triage" });
      const action = createPiAction(db, {
        action_type: "issue.status_update",
        id: "status-update-explicit-batch",
        payload_json: JSON.stringify({
          issue_ids: [815, 816],
          reason: "用户要求放入待办",
          status: "todo"
        }),
        project_id: "demo",
        status: "approved"
      });

      const result = await dispatchPiAction({ database: db }, action);

      expect(result).toMatchObject({
        accepted: 2,
        project_id: "demo",
        requested_status: "todo",
        status: "completed"
      });
      expect([815, 816].map((id) => getIssue(db, id)?.status)).toEqual(["todo", "todo"]);
    });

  test("human_review.respond dispatch accepts the completed Run without creating a retry Run", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      insertIssue(db, { issueID: 827, projectID: "demo", status: "needs_user" });
      const run = createIssueRun(db, 827);
      db.sqlite.run(
        "update issue_runs set status='succeeded', ended_at=? where id=?",
        ["2026-08-01T00:00:00Z", run.id]
      );
      const request = createHumanReviewRequest(db, 827, {
        question: "是否接受离线实现，并由用户后续手动执行真实 smoke？"
      });
      const action = createPiAction(db, {
        action_type: "human_review.respond",
        id: "human-review-response-827",
        issue_id: 827,
        payload_json: JSON.stringify({
          action: "accept",
          comment: "接受当前实现；真实 smoke 后续手动执行。",
          issue_id: 827,
          review_request_id: request.id,
          review_revision: request.revision
        }),
        project_id: "demo",
        status: "approved"
      });

      await dispatchPiAction({ database: db }, action);

      expect(getIssue(db, 827)?.status).toBe("in_progress");
      expect(listIssueRuns(db, 827)).toHaveLength(1);
      expect(readIssueDecisionProjection(db, 827)).toMatchObject({
        owner: "pi",
        phase: "pi_queued",
        request: { id: request.id, status: "accepted" }
      });
    });

  test("issue completion watch create/cancel dispatch persists watch rows after approval", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      insertIssue(db, { issueID: 547, projectID: "demo", status: "todo" });
      const createAction = createPiAction(db, {
        action_type: "issue_completion_watch.create",
        id: "watch-create-action",
        payload_json: JSON.stringify({
          issue_ids: [547],
          project_id: "demo",
          source_event_id: "event-547",
          target_channel: "feishu",
          target_chat_id: "oc_group"
        }),
        project_id: "demo",
        status: "approved"
      });

      const created = await dispatchPiAction({ database: db }, createAction) as { watch_id?: string };
      const watchID = created.watch_id ?? "";

      expect(created).toMatchObject({
        already_satisfied: false,
        target_channel: "feishu",
        watched_issues: [expect.objectContaining({ id: 547, status: "todo" })]
      });
      expect(getPiIssueCompletionWatch(db, watchID)).toMatchObject({
        status: "active",
        target_chat_id: "oc_group",
        items: [expect.objectContaining({ issue_id: 547 })]
      });

      const cancelAction = createPiAction(db, {
        action_type: "issue_completion_watch.cancel",
        id: "watch-cancel-action",
        payload_json: JSON.stringify({ reason: "user_cancel", watch_id: watchID }),
        project_id: "demo",
        status: "approved"
      });
      const cancelled = await dispatchPiAction({ database: db }, cancelAction);

      expect(cancelled).toMatchObject({
        current_status: "cancelled",
        watch_id: watchID
      });
      expect(getPiIssueCompletionWatch(db, watchID)).toMatchObject({
        error: "user_cancel",
        status: "cancelled"
      });
    });
  test("session.resume_followup sends a new session message and updates turn refs", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      insertProject(db, "demo");
      insertIssueRunSession(db, { issueID: 305, projectID: "demo", sessionID: "thread-305", turnID: "turn-old" });
      const action = createPiAction(db, {
        action_type: "session.resume_followup",
        id: "resume-action",
        issue_id: 305,
        payload_json: JSON.stringify({
          expected_issue_updated_at: "2026-06-10T07:00:00Z",
          expected_provider_turn_id: "turn-old",
          expected_run_id: "issue-305-attempt-1",
          expected_session_updated_at: "2026-06-10T07:01:00Z",
          issue_id: 305,
          prompt: "Inspect current state and continue safely.",
          provider: "codex",
          provider_session_id: "thread-305"
        }),
        project_id: "demo",
        status: "approved"
      });
      await dispatchPiAction({ database: db, providers: { codex: provider } }, action);

      expect(provider.calls).toEqual([{ prompt: "Inspect current state and continue safely.\n\nXuanwu Run ID: issue-305-attempt-1", sessionId: "thread-305" }]);
      expect(JSON.parse(getAgentSession(db, "codex:thread-305")?.raw_ref ?? "{}")).toMatchObject({
        provider_turn_id: "turn-followup"
      });
      expect(listIssueRuns(db, 305).at(-1)).toMatchObject({ provider_turn_id: "turn-followup" });
      expect(listIssueEvents(db, 305).map((event) => event.type)).toContain("issue.supervisor_resume_followup");
    });

  test("run.interrupt dispatches an approved revision-bound control action", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      insertProject(db, "demo");
      insertIssueRunSession(db, {
        issueID: 306,
        projectID: "demo",
        sessionID: "thread-306",
        turnID: "turn-306"
      });
      const action = createPiAction(db, {
        action_type: "run.interrupt",
        approved_by: "test:user",
        id: "run-interrupt-action",
        issue_id: 306,
        payload_json: JSON.stringify({
          action: "interrupt",
          expected_attempt_revision: 0,
          expected_revision: 0,
          reason: "stop current run",
          run_id: "xw:run:issue_runs:issue-306-attempt-1"
        }),
        project_id: "demo",
        status: "approved"
      });

      await expect(dispatchPiAction({ database: db, providers: { codex: provider } }, action))
        .resolves.toMatchObject({ mutation: { action: "interrupt" } });
      expect(provider.calls).toContainEqual(expect.objectContaining({
        sessionId: "thread-306",
        turnId: "turn-306"
      }));
      expect(db.sqlite.query<{ status: string }, []>(
        "select status from run_attempts where issue_run_id='issue-306-attempt-1' order by sequence desc limit 1"
      ).get()).toEqual({ status: "interrupted" });
    });

  test("work.cancel dispatches an approved revision-bound control action", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      insertIssue(db, { issueID: 307, projectID: "demo", status: "triage" });
      const workID = "xw:work:issues:307" as const;
      const work = getIssueAsWork(db, 307);
      if (!work) throw new Error("missing Work projection");
      const action = createPiAction(db, {
        action_type: "work.cancel",
        approved_by: "test:user",
        id: "work-cancel-action",
        issue_id: 307,
        payload_json: JSON.stringify({
          action: "cancel",
          expected_revision: work.revision,
          reason: "cancel current Work",
          work_id: workID
        }),
        project_id: "demo",
        status: "approved"
      });

      await expect(dispatchPiAction({ database: db }, action))
        .resolves.toMatchObject({ mutation: { applied: true }, work: { status: "cancelled" } });
      expect(getIssue(db, 307)).toMatchObject({ status: "cancelled" });
    });

  test("notification preference approval dispatches the persisted structured choice", async () => {
      const db = await fixtureDb();
      insertProject(db, "demo");
      const action = createPiAction(db, {
        action_type: "notification.preference.update",
        approved_by: "test:user",
        conversation_id: "conv-notification",
        id: "notification-preference-action",
        payload_json: JSON.stringify({
          mode: "quiet",
          project_id: "demo",
          scope: "project",
          temporary: false
        }),
        project_id: "demo",
        status: "approved"
      });

      await expect(dispatchPiAction({ database: db }, action)).resolves.toMatchObject({
        preference: { mode: "quiet", project_id: "demo", scope: "project" }
      });
      expect(resolvePiNotificationPreference(db, { projectID: "demo" })).toMatchObject({
        effective: { mode: "quiet" },
        source: "project"
      });
    });

  test("issue.retry_after records due time without resuming the provider", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      insertProject(db, "demo");
      insertIssueRunSession(db, { issueID: 306, projectID: "demo", sessionID: "thread-306", turnID: "turn-old" });
      const action = createPiAction(db, {
        action_type: "issue.retry_after",
        id: "retry-after-action",
        issue_id: 306,
        payload_json: JSON.stringify({
          issue_id: 306,
          reason: "provider_rate_limited",
          expected_issue_updated_at: "2026-06-10T07:00:00Z",
          expected_run_id: "issue-306-attempt-1",
          retry_after_at: "2026-06-10T08:10:00Z",
          source_event_id: 7
        }),
        project_id: "demo",
        status: "approved"
      });
      await dispatchPiAction({ database: db, providers: { codex: provider } }, action);

      expect(provider.calls).toEqual([]);
      expect(getIssue(db, 306)).toMatchObject({
        auto_retry_next_at: "2026-06-10T08:10:00Z",
        auto_retry_reason: "provider_rate_limited",
        status: "in_progress"
      });
      expect(listIssueEvents(db, 306).map((event) => event.type)).toContain("issue.retry_after_scheduled");
    });

  test("issue.retry queues a stale issue and records supervisor result", async () => {
      const db = await fixtureDb();
      const provider = new SupervisorProvider();
      const kickedProjects: string[] = [];
      insertProject(db, "demo", { autoRun: 1 });
      insertIssueRunSession(db, { issueID: 309, projectID: "demo", sessionID: "thread-309", turnID: "turn-old" });
      const action = createPiAction(db, {
        action_type: "issue.retry",
        id: "retry-action",
        issue_id: 309,
        payload_json: JSON.stringify({
          diagnosis_code: "provider_transient_network_error",
          expected_issue_updated_at: "2026-06-10T07:00:00Z",
          expected_run_id: "issue-309-attempt-1",
          issue_id: 309,
          reason: "transient provider disconnect"
        }),
        project_id: "demo",
        status: "approved"
      });
      db.sqlite.run("update issues set updated_at=? where id=309", ["2026-06-10T07:02:00Z"]);

      await dispatchPiAction({
        database: db,
        providers: { codex: provider },
        startProjectLoop: (_runtime, projectID) => kickedProjects.push(projectID)
      }, action);

      expect(getIssue(db, 309)).toMatchObject({ status: "todo", auto_retry_next_at: "" });
      expect(listIssueRuns(db, 309).at(-1)).toMatchObject({
        ended_at: expect.stringMatching(/Z$/),
        exit_reason: "superseded_by:xw:run:issue_runs:issue-309-attempt-2",
        status: "cancelled"
      });
      expect(listIssueEvents(db, 309).map((event) => event.type)).toEqual(expect.arrayContaining([
        "issue.status_changed",
        "issue.supervisor_retry"
      ]));
      expect(kickedProjects).toEqual(["demo"]);
      expect(listIssueSupervisorEvents(db, { issueId: 309 })).toContainEqual(expect.objectContaining({
        action_id: "retry-action",
        action_type: "issue.retry",
        event_type: "result"
      }));
    });
});
