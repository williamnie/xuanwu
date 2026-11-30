import { expect, test, describe } from "bun:test";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";
import { buildIssueCompletionCard, recordIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { createHumanReviewRequest, readIssueDecisionProjection, reviewHumanIssue } from "../domain/review/humanReview.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { ContinuingProvider, FreshSessionProvider, fixture, completedIssue, continuationStreaks, decision } from "./piAcceptanceApplicationTestFixtures.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { createIssueRun, updateIssueRuntime } from "../db/repositories/issueRuns.ts";
import type { RunnerDatabase } from "../db/database.ts";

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

describe("PI acceptance decision application", () => {
  test("pauses same-session continuation and notifies the user after three no-progress Runs", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const published: Array<{ type: string }> = [];
    const issue = completedIssue(db, "No-progress loop", "session-loop", "turn-1");
    const runtime = {
      bus: { publish: (event: { type: string }) => published.push(event) },
      database: db,
      providers: { codex: provider }
    };

    for (let index = 0; index < 2; index += 1) {
      const card = await buildIssueCompletionCard(db, issue.id);
      const updated = await applyPiAcceptanceDecision(
        runtime,
        card,
        decision("continue_same_session", "继续完成实现。", undefined, false)
      );
      expect(updated.status).toBe("in_progress");
    }
    const thirdCard = await buildIssueCompletionCard(db, issue.id);
    const updated = await applyPiAcceptanceDecision(
      runtime,
      thirdCard,
      decision("continue_same_session", "继续完成实现。", undefined, false)
    );

    expect(updated.status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(2);
    expect(listIssueRuns(db, issue.id)).toHaveLength(3);
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({
      owner: "human",
      phase: "human_review",
      // 执行者已报完成、PI 无法核验：人工可直接接受当前交付（#996）。
      request: { kind: "acceptance" }
    });
    expect(published).toContainEqual(expect.objectContaining({ type: "pi.needs_user" }));
    expect(continuationStreaks(db, issue.id)).toEqual([1, 2, 3]);

    const request = readIssueDecisionProjection(db, issue.id).request!;
    await reviewHumanIssue(db, issue.id, {
      action: "accept", comment: "人工核验通过", review_request_id: request.id, review_revision: request.revision
    });
    const afterHuman = await applyPiAcceptanceDecision(
      runtime,
      await buildIssueCompletionCard(db, issue.id),
      decision("continue_same_session", "仍无法独立核验。", undefined, false)
    );
    expect(afterHuman.status).toBe("done");
    expect(provider.inputs).toHaveLength(2);
  });

  test("resets the no-progress streak when PI observes meaningful progress", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const issue = completedIssue(db, "Progressing loop", "session-progress", "turn-1");
    const runtime = { database: db, providers: { codex: provider } };
    for (const madeProgress of [false, true, false]) {
      const card = await buildIssueCompletionCard(db, issue.id);
      const updated = await applyPiAcceptanceDecision(
        runtime,
        card,
        decision("continue_same_session", "继续完成实现。", undefined, madeProgress)
      );
      expect(updated.status).toBe("in_progress");
    }

    expect(provider.inputs).toHaveLength(3);
    expect(listIssueRuns(db, issue.id)).toHaveLength(4);
    expect(continuationStreaks(db, issue.id)).toEqual([1, 0, 1]);
  });

  test("does not race past an open human review request", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Human owned");
    updateIssue(db, issue.id, { status: "needs_user" });
    createHumanReviewRequest(db, issue.id, { question: "请确认产品范围。" });
    updateIssue(db, issue.id, { status: "in_progress" });
    const card = await buildIssueCompletionCard(db, issue.id);

    await expect(applyPiAcceptanceDecision({ database: db }, card, decision("accept")))
      .rejects.toThrow("cannot bypass an open human review request");
    expect(getIssue(db, issue.id)?.status).toBe("in_progress");
  });

  test("does not treat acceptance of a bounded product decision as terminal delivery acceptance", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Product decision only");
    const originCard = await buildIssueCompletionCard(db, issue.id);
    recordIssueCompletionCard(db, originCard, "test");
    updateIssue(db, issue.id, { status: "needs_user" });
    const request = createHumanReviewRequest(db, issue.id, {
      evidence_refs: [`completion-card:${originCard.fingerprint}`],
      kind: "decision",
      question: "是否选择方案 A？"
    });
    await reviewHumanIssue(db, issue.id, {
      action: "accept",
      comment: "选择方案 A。",
      review_request_id: request.id,
      review_revision: request.revision
    });
    const card = await buildIssueCompletionCard(db, issue.id);

    const updated = await applyPiAcceptanceDecision(
      { database: db },
      card,
      decision("needs_user", "还需要另一个独立产品决定。")
    );

    expect(updated.status).toBe("needs_user");
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({
      owner: "human",
      request: { kind: "decision", revision: 2, status: "open" }
    });
    expect(db.sqlite.query<{ count: number }, [number]>(
      "select count(*) as count from issue_events where issue_id=? and type='issue.pi_human_acceptance_honored.v1'"
    ).get(issue.id)?.count).toBe(0);
  });

  for (const action of ["continue_same_session", "retry"] as const) {
    test(`Q7 authorization survives ${action} without accepting delivery or widening its scope`, async () => {
      const db = await fixture();
      const provider = action === "retry" ? new FreshSessionProvider() : new ContinuingProvider();
      const issue = completedIssue(db, "Qoder Q7：安装登录与真实账号最终验收", "q7-codex-session", "q7-blocked-turn");
      const originCard = await buildIssueCompletionCard(db, issue.id);
      await applyPiAcceptanceDecision(
        { database: db },
        originCard,
        decision(
          "needs_user",
          "请授权安装、登录和真实付费测试，并提供认证方式及预算上限。",
          "risk_acceptance"
        )
      );
      const request = readIssueDecisionProjection(db, issue.id).request!;
      expect(request).toMatchObject({ kind: "risk_acceptance", status: "open" });

      await reviewHumanIssue(db, issue.id, {
        action: "accept",
        comment: "授权真实测试；认证使用已登录的 local-cli；MAX_PAID_TURNS=10；MAX_CREDITS=3。",
        review_request_id: request.id,
        review_revision: request.revision
      });
      const answeredCard = await buildIssueCompletionCard(db, issue.id);
      const updated = await applyPiAcceptanceDecision(
        { database: db, providers: { codex: provider } },
        answeredCard,
        decision(action, "按已授权预算继续 Q7 真实验收。")
      );

      expect(updated.status).toBe("in_progress");
      expect(provider.inputs).toHaveLength(1);
      if (action === "continue_same_session") {
        expect(provider.inputs[0]).toMatchObject({
          session: { provider: "codex", sessionId: "q7-codex-session", turnId: "q7-blocked-turn" }
        });
      }
      expect(provider.inputs[0]?.prompt).toContain("已认证的人类回复类型：risk_acceptance");
      expect(provider.inputs[0]?.prompt).toContain("已认证的人类回复动作：accept");
      expect(provider.inputs[0]?.prompt).toContain("MAX_PAID_TURNS=10；MAX_CREDITS=3");
      expect(provider.inputs[0]?.prompt).toContain("release or paid-operation gates remain binding");
      expect(listIssueRuns(db, issue.id)).toMatchObject([
        { attempt: 1, provider_session_id: "q7-codex-session", provider_turn_id: "q7-blocked-turn" },
        { attempt: 2, provider_session_id: action === "retry" ? "session-fresh" : "q7-codex-session",
          provider_turn_id: action === "retry" ? "turn-fresh" : "turn-next" }
      ]);
      expect(db.sqlite.query<{ count: number }, [number]>(
        "select count(*) as count from issue_events where issue_id=? and type='issue.pi_human_acceptance_honored.v1'"
      ).get(issue.id)?.count).toBe(0);
    });
  }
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
});
