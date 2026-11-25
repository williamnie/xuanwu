import { expect, test } from "bun:test";
import { fixture } from "./humanReviewTestFixtures.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { createIssueRun, updateIssueRuntime } from "../../db/repositories/issueRuns.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { createHumanReviewRequest, readIssueDecisionProjection, reviewHumanIssue } from "./humanReview.ts";
import { projectClaudeSdkMessage, createClaudeSdkStreamState } from "../../providers/claude/sdkStream.ts";
import type { ExecutorProvider, ProviderRecoveryInput } from "../../providers/types.ts";
import type { RunnerDatabase } from "../../db/database.ts";

async function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function awaitingReview(db: RunnerDatabase) {
  const issue = createIssue(db, { project_id: "demo", status: "needs_user", title: "Claude revision" });
  const previous = createIssueRun(db, issue.id);
  updateIssueRuntime(db, issue.id, { issue_run_id: previous.id, provider: "claude", provider_session_id: "session", provider_turn_id: "old" });
  db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", ["2026-07-31T00:00:00Z", previous.id]);
  const request = createHumanReviewRequest(db, issue.id, { question: "调整交付？" });
  const answer = { action: "request_changes", comment: "补充验证", review_request_id: request.id, review_revision: request.revision };
  return { answer, issue, previous, request };
}

function claudeProvider(recover: (input: ProviderRecoveryInput) => Promise<{ runId: string; session: { provider: "claude"; sessionId: string; turnId: string } }>): ExecutorProvider {
  return {
    id: "claude", capabilities: ["issue_execution", "resume_session"],
    run: async () => { throw new Error("must resume"); },
    sendSessionMessage: async () => { throw new Error("must use Run events"); },
    recover
  };
}

test.each([false, true])("Claude human revision persists terminal Run events (failed=%s)", async (failed) => {
  const db = await fixture();
  const { answer, issue } = await awaitingReview(db);
  let recovered = false;
  const provider = claudeProvider(async (input) => {
    recovered = true;
    expect(input.session.sessionId).toBe("session");
    const state = createClaudeSdkStreamState();
    for (const message of [
      { type: "assistant", session_id: "session", uuid: "new", message: { content: [{ type: "text", text: "Verified.\nRUNNER_OUTCOME: completed" }] } },
      { type: "result", subtype: failed ? "error_during_execution" : "success", is_error: failed, errors: failed ? ["execution failed"] : [], session_id: "session", uuid: "new", result: failed ? "execution failed" : "Verified.\nRUNNER_OUTCOME: completed" }
    ]) for (const event of projectClaudeSdkMessage(message, state)) input.onEvent?.(event);
    return { runId: "sdk-run", session: { provider: "claude", sessionId: "session", turnId: "new" } };
  });
  await reviewHumanIssue(db, issue.id, answer, { providers: { claude: provider } });
  await waitFor(() => listIssueEvents(db, issue.id, { types: ["issue.pi_acceptance_requested.v1"] }).length > 0);
  expect(recovered).toBe(true);
  const run = listIssueRuns(db, issue.id).at(-1)!;
  expect(run.status).toBe(failed ? "failed" : "succeeded");
  expect(run.ended_at).not.toBe("");
});

test("the review answer returns while the resumed turn is still running", async () => {
  const db = await fixture();
  const { answer, issue } = await awaitingReview(db);
  let finish!: () => void;
  const provider = claudeProvider(async () => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return { runId: "sdk-run", session: { provider: "claude", sessionId: "session", turnId: "new" } };
  });
  const answered = await reviewHumanIssue(db, issue.id, answer, { providers: { claude: provider } });
  expect(answered.status).toBe("in_progress");
  expect(listIssueRuns(db, issue.id).at(-1)?.ended_at).toBe("");
  // 回复已落账：反馈状态立即可见，不必等整轮结束。
  expect(listIssueEvents(db, issue.id, { types: ["issue.human_revision_resumed.v1", "issue.human_review_response_applied.v1"] })).toHaveLength(2);
  expect(readIssueDecisionProjection(db, issue.id).request?.status).toBe("changes_requested");
  await waitFor(() => typeof finish === "function");
  finish();
});

test("a background recovery failure closes the Run and asks PI", async () => {
  const db = await fixture();
  const { answer, issue } = await awaitingReview(db);
  const provider = claudeProvider(async () => { throw new Error("session vanished"); });
  await reviewHumanIssue(db, issue.id, answer, { providers: { claude: provider } });
  await waitFor(() => listIssueEvents(db, issue.id, { types: ["issue.human_revision_resume_failed.v1"] }).length > 0);
  expect(listIssueRuns(db, issue.id).at(-1)).toMatchObject({ status: "failed", error: "session vanished" });
  expect(listIssueRuns(db, issue.id).at(-1)?.ended_at).not.toBe("");
  await waitFor(() => listIssueEvents(db, issue.id, { types: ["issue.pi_acceptance_requested.v1"] }).length > 0);
});

test("an offline remote node is refused before any Run is created", async () => {
  const db = await fixture();
  const { answer, issue } = await awaitingReview(db);
  const provider: ExecutorProvider = {
    ...claudeProvider(async () => { throw new Error("must not run"); }),
    runtimeStatus: () => ({ active_sessions: 0, api_key_configured: false, mode: "remote", ready: false, reason: "node offline" })
  };
  const runsBefore = listIssueRuns(db, issue.id).length;
  await expect(reviewHumanIssue(db, issue.id, answer, { providers: { claude: provider } })).rejects.toThrow("node offline");
  expect(listIssueRuns(db, issue.id)).toHaveLength(runsBefore);
  expect(getIssue(db, issue.id)?.status).toBe("needs_user");
  expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({ owner: "human", request: { status: "open" } });
});

test("after the Issue is switched to another executor, request_changes starts a new Run instead of resuming the old Session", async () => {
  const db = await fixture();
  const { answer, issue } = await awaitingReview(db);
  db.sqlite.run("update issues set agent_profile_id='xuanwu-provider-codex' where id=?", [issue.id]);
  const runsBefore = listIssueRuns(db, issue.id).length;
  const provider = claudeProvider(async () => { throw new Error("must not resume the old Claude Session"); });
  const answered = await reviewHumanIssue(db, issue.id, answer, { providers: { claude: provider } });
  expect(listIssueEvents(db, issue.id, { types: ["issue.human_revision_resumed.v1"] })).toHaveLength(0);
  expect(listIssueEvents(db, issue.id, { types: ["issue.human_review_superseded.v1"] }).map(event => JSON.parse(event.payload)).at(-1)).toMatchObject({ reason: "executor_changed:claude->codex" });
  expect(listIssueEvents(db, issue.id, { types: ["issue.comment"] }).map(event => JSON.parse(event.payload)).at(-1)).toMatchObject({ body: "补充验证" });
  expect(readIssueDecisionProjection(db, issue.id).request?.status).not.toBe("open");
  expect(["todo", "in_progress"]).toContain(answered.status);
  expect(listIssueRuns(db, issue.id).length + (answered.status === "todo" ? 1 : 0)).toBeGreaterThan(runsBefore);
});
