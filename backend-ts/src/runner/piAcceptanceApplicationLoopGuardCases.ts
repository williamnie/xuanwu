import { expect, test } from "bun:test";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { createIssueRun, updateIssueRuntime } from "../db/repositories/issueRuns.ts";
import { listIssueRuns } from "../db/repositories/issues.ts";
import { buildIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { readIssueDecisionProjection } from "../domain/review/humanReview.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { ContinuingProvider, FreshSessionProvider, completedIssue, decision, fixture } from "./piAcceptanceApplicationTestFixtures.ts";

const HOOK_NOT_READY = "Claude 启动 hook 未就绪，请在 herdr 终端检查登录、目录信任和 hooks 设置；未发送任务";

function failLatestRun(db: RunnerDatabase, issueID: number, error: string): void {
  const run = listIssueRuns(db, issueID).at(-1)!;
  db.sqlite.run("update issue_runs set status='failed', exit_reason='provider_reported_failed', error=? where id=?", [error, run.id]);
}

function appendFailedRun(db: RunnerDatabase, issueID: number, error: string): void {
  const run = createIssueRun(db, issueID);
  updateIssueRuntime(db, issueID, { issue_run_id: run.id, provider: "codex", provider_session_id: "session-env", provider_turn_id: "" });
  db.sqlite.run("update issue_runs set status='failed', ended_at=?, exit_reason='provider_reported_failed', error=? where id=?",
    [new Date(Date.now() + 2_000).toISOString(), error, run.id]);
  recordIssueEvent(db, issueID, "issue.pi_acceptance_requested.v1", { issue_run_id: run.id });
}

function continuationCounts(db: RunnerDatabase, issueID: number): number[] {
  return db.sqlite.query<{ payload: string }, [number]>(
    "select payload from issue_events where issue_id=? and type='issue.pi_continuation_progress.v1' order by id"
  ).all(issueID).map((row) => Number(JSON.parse(row.payload).continuation_count));
}

export function registerPiAcceptanceApplicationLoopGuardCases() {
  test("caps automatic same-session continuations even when every Run reports progress (#996)", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const issue = completedIssue(db, "Unverifiable delivery", "session-loop", "turn-1");
    const runtime = { database: db, providers: { codex: provider } };
    for (let index = 0; index < 3; index += 1) {
      const updated = await applyPiAcceptanceDecision(runtime, await buildIssueCompletionCard(db, issue.id),
        decision("continue_same_session", "补充可核验的测试证据。"));
      expect(updated.status).toBe("in_progress");
    }
    const updated = await applyPiAcceptanceDecision(runtime, await buildIssueCompletionCard(db, issue.id),
      decision("continue_same_session", "补充可核验的测试证据。"));

    expect(updated.status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(3);
    expect(listIssueRuns(db, issue.id)).toHaveLength(4);
    expect(continuationCounts(db, issue.id)).toEqual([1, 2, 3, 4]);
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({ owner: "human", request: { kind: "acceptance" } });
  });

  test("pauses continuation immediately when the Run's node was offline", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const issue = completedIssue(db, "Offline node", "session-offline", "turn-1");
    failLatestRun(db, issue.id, "node node_a5b972921a13 is offline");

    const updated = await applyPiAcceptanceDecision({ database: db, providers: { codex: provider } },
      await buildIssueCompletionCard(db, issue.id), decision("continue_same_session", "继续核验。"));

    expect(updated.status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(0);
    expect(listIssueRuns(db, issue.id)).toHaveLength(1);
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({ owner: "human", request: { kind: "decision" } });
  });

  test("allows one automatic retry after a startup failure that never sent the task", async () => {
    const db = await fixture();
    const provider = new FreshSessionProvider();
    const issue = completedIssue(db, "Startup flake", "session-flake", "turn-1");
    failLatestRun(db, issue.id, HOOK_NOT_READY);

    const updated = await applyPiAcceptanceDecision({ database: db, providers: { codex: provider } },
      await buildIssueCompletionCard(db, issue.id), decision("retry", "环境恢复后用新 Session 执行。"));

    expect(updated.status).toBe("in_progress");
    expect(provider.inputs).toHaveLength(1);
  });

  for (const action of ["retry", "continue_same_session"] as const) {
    test(`stops ${action} after two consecutive Runs never sent the task (#1018)`, async () => {
      const db = await fixture();
      const provider = action === "retry" ? new FreshSessionProvider() : new ContinuingProvider();
      const issue = completedIssue(db, "Startup broken", "session-env", "turn-1");
      failLatestRun(db, issue.id, HOOK_NOT_READY);
      appendFailedRun(db, issue.id, "Claude 终端未就绪，请在 herdr 检查登录、目录信任或确认框；未发送任务");

      const updated = await applyPiAcceptanceDecision({ database: db, providers: { codex: provider } },
        await buildIssueCompletionCard(db, issue.id), decision(action, "再试一次。"));

      expect(updated.status).toBe("needs_user");
      expect(provider.inputs).toHaveLength(0);
      expect(listIssueRuns(db, issue.id)).toHaveLength(2);
    });
  }

  test("does not treat an ordinary provider failure as an environment failure", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const issue = completedIssue(db, "Ordinary failure", "session-turns", "turn-1");
    failLatestRun(db, issue.id, "Reached maximum number of turns (50)");
    appendFailedRun(db, issue.id, "Reached maximum number of turns (50)");

    const updated = await applyPiAcceptanceDecision({ database: db, providers: { codex: provider } },
      await buildIssueCompletionCard(db, issue.id), decision("continue_same_session", "继续完成剩余工作。"));

    expect(updated.status).toBe("in_progress");
    expect(provider.inputs).toHaveLength(1);
  });
}
