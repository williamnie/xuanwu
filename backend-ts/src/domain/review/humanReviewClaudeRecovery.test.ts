import { expect, test } from "bun:test";
import { fixture } from "./humanReviewTestFixtures.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { createIssueRun, updateIssueRuntime } from "../../db/repositories/issueRuns.ts";
import { listIssueRuns } from "../../db/repositories/issues.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { createHumanReviewRequest, reviewHumanIssue } from "./humanReview.ts";
import { projectClaudeSdkMessage, createClaudeSdkStreamState } from "../../providers/claude/sdkStream.ts";
import type { ExecutorProvider } from "../../providers/types.ts";

test.each([false, true])("Claude human revision persists terminal Run events (failed=%s)", async (failed) => {
  const db = await fixture();
  const issue = createIssue(db, { project_id: "demo", status: "needs_user", title: "Claude revision" });
  const previous = createIssueRun(db, issue.id);
  updateIssueRuntime(db, issue.id, { issue_run_id: previous.id, provider: "claude", provider_session_id: "session", provider_turn_id: "old" });
  db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", ["2026-07-31T00:00:00Z", previous.id]);
  const request = createHumanReviewRequest(db, issue.id, { question: "调整交付？" });
  let recovered = false;
  const provider: ExecutorProvider = {
    id: "claude", capabilities: ["issue_execution", "resume_session"],
    run: async () => { throw new Error("must resume"); },
    sendSessionMessage: async () => { throw new Error("must use Run events"); },
    recover: async (input) => {
      recovered = true;
      expect(input.session.sessionId).toBe("session");
      const state = createClaudeSdkStreamState();
      for (const message of [
        { type: "assistant", session_id: "session", uuid: "new", message: { content: [{ type: "text", text: "Verified.\nRUNNER_OUTCOME: completed" }] } },
        { type: "result", subtype: failed ? "error_during_execution" : "success", is_error: failed, errors: failed ? ["execution failed"] : [], session_id: "session", uuid: "new", result: failed ? "execution failed" : "Verified.\nRUNNER_OUTCOME: completed" }
      ]) for (const event of projectClaudeSdkMessage(message, state)) input.onEvent?.(event);
      return { runId: "sdk-run", session: { provider: "claude", sessionId: "session", turnId: "new" } };
    }
  };
  await reviewHumanIssue(db, issue.id, { action: "request_changes", comment: "补充验证", review_request_id: request.id, review_revision: request.revision }, { providers: { claude: provider } });
  expect(recovered).toBe(true);
  const run = listIssueRuns(db, issue.id).at(-1)!;
  expect(run.status).toBe(failed ? "failed" : "succeeded");
  expect(run.ended_at).not.toBe("");
  expect(listIssueEvents(db, issue.id, { types: ["issue.pi_acceptance_requested.v1"] }).length).toBeGreaterThan(0);
});
