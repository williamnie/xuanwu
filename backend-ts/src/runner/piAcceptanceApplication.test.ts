import { setMemoryReflectionEnabled } from "../pi/memory/memoryReflectionQueue.ts";
import { acceptThroughBrain } from "./piAcceptanceApplicationTestFixtures.ts";
import { evidenceReuseFixture, reuseReport } from "../domain/acceptance/evidenceReuseTestSupport.ts";
import { EXECUTION_EVIDENCE_REVOKED_EVENT } from "../domain/acceptance/priorExecutionEvidence.ts";
import { writeFile } from "node:fs/promises";
import { githubWorkAcceptanceProblem } from "../integrations/github/issueWorkflow.ts";
import { seedMemoryExperience } from "../pi/memory/memoryExperienceTestFixtures.ts";
import { expect, test, describe } from "bun:test";
import { join } from "node:path";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { buildIssueCompletionCard, recordIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { readIssueDecisionProjection, reviewHumanIssue, createHumanReviewRequest } from "../domain/review/humanReview.ts";
import { diagnoseIssueState } from "../pi/issues/issueStateManager.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { observeGitHubIssue, updateGitHubIssueCase } from "../integrations/github/issueCaseStore.ts";
import { ContinuingProvider, fixture, completedIssue, decision, FreshSessionProvider, selectProviderDefaultProfile } from "./piAcceptanceApplicationTestFixtures.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";

describe("PI acceptance decision application", () => {
  for (const stage of ["investigate", "repair"] as const) test(`accepts ${stage} report corrections using matched prior commands`, async () => {
    const f = await evidenceReuseFixture();
    try {
      f.bindGitHub(stage);
      await f.run([{ command: "bun test", exit: 0 }], "missing report fields");
      const card = await f.run([], reuseReport(stage));
      expect((await acceptThroughBrain({ database: f.db }, card, decision("accept"))).status).toBe("done");
      expect(listIssueRuns(f.db, f.issue.id)).toHaveLength(2);
      expect(f.db.sqlite.query("select count(*) n from pi_memory_items").get()).toEqual({ n: 0 });
    } finally { await f.close(); }
  });

  for (const change of ["workspace", "revocation"] as const) test(`rejects a formerly reusable card after ${change}`, async () => {
    const f = await evidenceReuseFixture();
    try {
      const source = await f.run([{ command: "bun test", exit: 0 }]);
      const card = await f.run();
      expect(card.prior_evidence?.items[0]?.status).toBe("reusable");
      if (change === "workspace") await writeFile(join(f.cwd, "input.txt"), "changed after card");
      else recordIssueEvent(f.db, f.issue.id, EXECUTION_EVIDENCE_REVOKED_EVENT,
        { source_card_fingerprint: source.fingerprint, reason: "撤回错误输入的观察" });
      await expect(applyPiAcceptanceDecision({ database: f.db }, card, decision("accept"))).rejects.toThrow("Prior execution evidence changed");
      expect(getIssue(f.db, f.issue.id)?.status).toBe("in_progress");
      expect(f.events().some(event => event.type === "issue.pi_acceptance_applied.v1")).toBe(false);
    } finally { await f.close(); }
  });

  test("stale prior green cannot satisfy a repair report with no new command", async () => {
    const f = await evidenceReuseFixture();
    try {
      f.bindGitHub("repair");
      await f.run([{ command: "bun test", exit: 0 }]);
      await writeFile(join(f.cwd, "input.txt"), "new implementation");
      const card = await f.run([], reuseReport("repair"));
      expect((await applyPiAcceptanceDecision({ database: f.db }, card, decision("accept"))).status).not.toBe("done");
      expect(f.events().find(event => event.type === "github.acceptance_contract_failed.v1")?.payload).toContain("code_snapshot_changed");
    } finally { await f.close(); }
  });

  test("non-GitHub acceptance cannot cite an invalid source or label history as new progress", async () => {
    const f = await evidenceReuseFixture();
    try {
      const source = await f.run([{ command: "bun test", exit: 0 }]);
      const card = await f.run();
      const progress = decision("accept");
      progress.progress.evidence_refs = [`run:${source.run.id}`];
      await expect(applyPiAcceptanceDecision({ database: f.db }, card, progress)).rejects.toThrow("not current Run progress");
      recordIssueEvent(f.db, f.issue.id, EXECUTION_EVIDENCE_REVOKED_EVENT, { source_run_id: source.run.id, reason: "撤回" });
      const invalid = await buildIssueCompletionCard(f.db, f.issue.id);
      const accept = decision("accept");
      accept.evidence_refs = [`run:${source.run.id}`];
      await expect(applyPiAcceptanceDecision({ database: f.db }, invalid, accept)).rejects.toThrow("requires revalidation");
    } finally { await f.close(); }
  });

  test("fresh validation satisfies a changed snapshot without inheriting the old green", async () => {
    const f = await evidenceReuseFixture();
    try {
      f.bindGitHub("repair");
      await f.run([{ command: "bun test", exit: 0 }]);
      await writeFile(join(f.cwd, "input.txt"), "new code");
      const fresh = await f.run([{ command: "bun test", exit: 0 }], reuseReport("repair"));
      expect(fresh.prior_evidence?.items[0]?.status).toBe("revalidation_required");
      expect((await acceptThroughBrain({ database: f.db }, fresh, decision("accept"))).status).toBe("done");
    } finally { await f.close(); }
  });

  test("report reader rechecks revocation instead of trusting a stored reusable projection", async () => {
    const f = await evidenceReuseFixture();
    try {
      f.bindGitHub();
      const source = await f.run([{ command: "bun test", exit: 0 }]);
      const card = await f.run([], reuseReport());
      expect(githubWorkAcceptanceProblem(f.db, card)).toBe("");
      recordIssueEvent(f.db, f.issue.id, EXECUTION_EVIDENCE_REVOKED_EVENT, { source_run_id: source.run.id, reason: "输入错误" });
      expect(githubWorkAcceptanceProblem(f.db, card)).toContain("撤回记录已变化");
    } finally { await f.close(); }
  });

  test("a new human decision resets the GitHub report retry budget once without accepting an invalid report", async () => {
    const db = await fixture(); const provider = new ContinuingProvider();
    const issue = completedIssue(db, "GitHub report recovery");
    observeGitHubIssue(db, { nodeId: "I_report", repositoryId: 1, repository: "acme/demo", number: 1,
      title: "Broken report", body: "", author: "author", url: "https://github.com/acme/demo/issues/1", state: "open", stateReason: "", updatedAt: new Date().toISOString(), labels: ["xuanwu"] }, "demo");
    updateGitHubIssueCase(db, "I_report", 1, { issue_id: issue.id, work_source_revision: 1, stage: "repair" });
    for (const runID of ["old-1", "old-2"]) recordIssueEvent(db, issue.id, "github.acceptance_contract_failed.v1", { run_id: runID, problem: "invalid report" });
    const runtime = { database: db, providers: { codex: provider } };
    expect((await applyPiAcceptanceDecision(runtime, await buildIssueCompletionCard(db, issue.id), decision("accept"))).status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(0);
    const request = readIssueDecisionProjection(db, issue.id).request!;
    await reviewHumanIssue(db, issue.id, { action: "accept", comment: "CI 限制已确认，请收尾本地验证并修正报告。", review_request_id: request.id, review_revision: request.revision });
    for (let i = 0; i < 2; i++) {
      expect((await applyPiAcceptanceDecision(runtime, await buildIssueCompletionCard(db, issue.id), decision("accept"))).status).toBe("in_progress");
    }
    expect(provider.inputs).toHaveLength(2);
    expect(provider.inputs[0]?.prompt).toContain("CI 限制已确认");
    expect(provider.inputs[0]?.prompt).toContain("reproduction.status 只能为 reproduced 或 not_reproduced");
    expect(provider.inputs[0]?.prompt).toContain("不能使用 verified_fixed");
    expect((await applyPiAcceptanceDecision(runtime, await buildIssueCompletionCard(db, issue.id), decision("accept"))).status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(2);
    expect(getIssue(db, issue.id)?.status).not.toBe("done");
  });

  test("automatically persists one reflection for accepted evidence; request failure never rolls back done", async () => {
    const db = await fixture();
    const seed = seedMemoryExperience(db);
    setMemoryReflectionEnabled(db, "demo", true);
    db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", [new Date().toISOString(), seed.legacyRunID]);
    recordIssueEvent(db, seed.issueID, "issue.pi_acceptance_requested.v1", { issue_run_id: seed.legacyRunID });
    const card = await buildIssueCompletionCard(db, seed.issueID);
    db.sqlite.run("create trigger reflection_storage_error before insert on pi_memory_reflections begin select raise(abort, 'storage unavailable'); end");
    expect((await acceptThroughBrain({ database: db }, card, decision("accept"))).status).toBe("done");
    db.sqlite.run("drop trigger reflection_storage_error");
    await acceptThroughBrain({ database: db }, card, decision("accept"));
    await acceptThroughBrain({ database: db }, card, decision("accept"));
    expect(db.sqlite.query("select status, attempts from pi_memory_reflections").all()).toEqual([{ status: "pending", attempts: 0 }]);
    expect(db.sqlite.query("select count(*) n from pi_memory_items").get()).toEqual({ n: 0 });
  });

  test("final failure persists a diagnostic reflection but needs_user does not", async () => {
    const db = await fixture();
    setMemoryReflectionEnabled(db, "demo", true);
    for (const outcome of ["failed", "needs_user"] as const) {
      const seed = seedMemoryExperience(db);
      db.sqlite.run("update issue_runs set status='failed', ended_at=? where id=?", [new Date().toISOString(), seed.legacyRunID]);
      recordIssueEvent(db, seed.issueID, "issue.pi_acceptance_requested.v1", { issue_run_id: seed.legacyRunID });
      const card = await buildIssueCompletionCard(db, seed.issueID);
      expect((await applyPiAcceptanceDecision({ database: db }, card, decision(outcome))).status).toBe(outcome);
    }
    const rows = db.sqlite.query<{ summary_json: string }, []>("select summary_json from pi_memory_reflections").all();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.summary_json).outcome).toBe("failed");
  });

  test("accepts the exact current card, persists semantic acceptance, and is idempotent", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Accept delivery");
    const card = await buildIssueCompletionCard(db, issue.id);
    const first = await acceptThroughBrain({ database: db }, card, decision("accept"));
    const replay = await acceptThroughBrain({ database: db }, card, decision("accept"));

    expect(first.status).toBe("done");
    expect(replay.status).toBe("done");
    expect(db.sqlite.query<{ count: number }, [number]>(
      "select count(*) as count from issue_events where issue_id=? and type='issue.pi_acceptance_applied.v1'"
    ).get(issue.id)?.count).toBe(1);
    expect(diagnoseIssueState(db, { includeDoneIssues: true, issueIDs: [issue.id] }).diagnostics).toEqual([]);
  });

  test("acceptance depends on PI's Session judgment, not Handoff artifacts", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Required handoff");
    const card = await buildIssueCompletionCard(db, issue.id);

    const accepted = await acceptThroughBrain({ database: db }, card, decision("accept"));
    expect(accepted.status).toBe("done");
  });

  test("PI can hold the Issue for one explicit human decision", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Need product choice");
    const card = await buildIssueCompletionCard(db, issue.id);
    const updated = await applyPiAcceptanceDecision(
      { database: db },
      card,
      decision("needs_user", "请确认是否接受这个范围取舍。")
    );

    expect(updated.status).toBe("needs_user");
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({
      owner: "human",
      phase: "human_review",
      request: { kind: "decision", question: "需要在原 Session 补充明确工作。" }
    });
  });

  test("shows the plain user_question to the human and keeps rationale for audit", async () => {
    const db = await fixture();
    const issue = completedIssue(db, "活动展示");
    const card = await buildIssueCompletionCard(db, issue.id);
    const texts: string[] = [];
    await applyPiAcceptanceDecision(
      { bus: { publish: (event: { text?: string }) => { texts.push(event.text ?? ""); } } as never, database: db },
      card,
      { ...decision("needs_user"), user_question: "活动展示做完了，但测试环境登录过期，没法验真实接口。请重新登录一下测试环境。" }
    );

    const request = readIssueDecisionProjection(db, issue.id).request!;
    expect(request.question).toBe("活动展示做完了，但测试环境登录过期，没法验真实接口。请重新登录一下测试环境。");
    expect(request.recommendation).toBe("");
    const text = texts.find((item) => item.includes(request.question))!;
    expect(text).toContain(`「活动展示」（#${issue.id}）需要你拿个主意`);
    // 缺信息/缺授权时不套“接受 / 要求调整 / 拒绝”。
    expect(text).not.toContain("要求调整");
  });
  test("PI retry creates a fresh Provider Session and a new canonical Run", async () => {
    const db = await fixture();
    const provider = new FreshSessionProvider("claude");
    const issue = completedIssue(db, "Retry delivery", "session-broken", "turn-broken", "claude");
    selectProviderDefaultProfile(db, issue.id, "claude");
    const card = await buildIssueCompletionCard(db, issue.id);
    const updated = await applyPiAcceptanceDecision(
      { database: db, providers: { claude: provider } },
      card,
      decision("retry", "原 Session 已损坏，读取工作区后从剩余步骤继续。")
    );

    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]?.model).toBe("");
    expect(provider.inputs[0]?.prompt).toContain("原 Session 已损坏");
    expect(provider.inputs[0]?.prompt).toContain("新 Session");
    expect(provider.inputs[0]?.prompt).toContain("不要因为任务是对话或没有仓库改动而使用 needs_user");
    expect(updated.status).toBe("in_progress");
    expect(listIssueRuns(db, issue.id)).toMatchObject([
      { attempt: 1, provider_session_id: "session-broken" },
      { attempt: 2, provider_session_id: "session-fresh", provider_turn_id: "turn-fresh", status: "succeeded" }
    ]);
  });

  test("stops automatic fresh-session retries at the safety limit", async () => {
    const db = await fixture();
    const provider = new FreshSessionProvider();
    const issue = completedIssue(db, "Retry guard", "session-latest", "turn-latest");
    recordIssueEvent(db, issue.id, "issue.pi_acceptance_applied.v1", { action: "retry", run_id: "old-1" });
    recordIssueEvent(db, issue.id, "issue.pi_acceptance_applied.v1", { action: "retry", run_id: "old-2" });
    const card = await buildIssueCompletionCard(db, issue.id);

    const updated = await applyPiAcceptanceDecision(
      { database: db, providers: { codex: provider } },
      card,
      decision("retry", "再开一个 Session 重试。")
    );

    expect(updated.status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(0);
    expect(listIssueRuns(db, issue.id)).toHaveLength(1);
    expect(readIssueDecisionProjection(db, issue.id)).toMatchObject({
      owner: "human",
      phase: "human_review"
    });
  });

  test("human approval reopens exhausted fresh-session retries without repeatedly resetting the budget", async () => {
    const db = await fixture();
    const provider = new FreshSessionProvider();
    const issue = completedIssue(db, "Regression #1020", "session-broken", "turn-broken");
    const runtime = { database: db, providers: { codex: provider } };
    const retry = async () => applyPiAcceptanceDecision(runtime,
      await buildIssueCompletionCard(db, issue.id), decision("retry", "新建会话继续执行。"));
    for (let i = 0; i < 2; i++) {
      recordIssueEvent(db, issue.id, "issue.pi_acceptance_applied.v1", { action: "retry" });
    }
    expect((await retry()).status).toBe("needs_user");
    expect(provider.inputs).toHaveLength(0);
    for (let round = 0; round < 2; round++) {
      const request = readIssueDecisionProjection(db, issue.id).request!;
      await reviewHumanIssue(db, issue.id, {
        action: "accept", comment: "远程节点已修复，请新建会话继续，保留现有改动。",
        review_request_id: request.id, review_revision: request.revision
      });
      // 即使所有事件同秒写入，也必须依据事件顺序正确计算本轮额度。
      db.sqlite.run("update issue_events set created_at='2026-11-04T00:00:00Z' where issue_id=?", [issue.id]);
      for (let i = 0; i < 2; i++) expect((await retry()).status).toBe("in_progress");
      expect(provider.inputs).toHaveLength((round + 1) * 2);
      expect(provider.inputs[round * 2]?.prompt).toContain("远程节点已修复");
      expect((await retry()).status).toBe("needs_user");
      expect(provider.inputs).toHaveLength((round + 1) * 2);
      expect(listIssueRuns(db, issue.id)).toHaveLength(1 + (round + 1) * 2);
    }
  });

  test("accepted delivery review blocks PI retry from creating another Provider Session", async () => {
    const db = await fixture();
    const provider = new FreshSessionProvider();
    const issue = completedIssue(db, "Accepted delivery", "session-original", "turn-original");
    const originCard = await buildIssueCompletionCard(db, issue.id);
    recordIssueCompletionCard(db, originCard, "test");
    updateIssue(db, issue.id, { status: "needs_user" });
    const request = createHumanReviewRequest(db, issue.id, {
      consequences: "真实 smoke 未执行",
      evidence_refs: [`completion-card:${originCard.fingerprint}`],
      kind: "acceptance",
      question: "是否接受当前离线实现？"
    });
    await reviewHumanIssue(db, issue.id, {
      action: "accept",
      comment: "接受当前交付，不要求真实 smoke。",
      review_request_id: request.id,
      review_revision: request.revision
    });
    const card = await buildIssueCompletionCard(db, issue.id);

    const updated = await applyPiAcceptanceDecision(
      { database: db, providers: { codex: provider } },
      card,
      decision("retry", "真实 smoke 未执行，应启动新 Session。")
    );

    expect(updated.status).toBe("done");
    expect(provider.inputs).toHaveLength(0);
    expect(listIssueRuns(db, issue.id)).toHaveLength(1);
    expect(db.sqlite.query<{ count: number }, [number]>(
      "select count(*) as count from issue_events where issue_id=? and type='issue.pi_human_acceptance_honored.v1'"
    ).get(issue.id)?.count).toBe(1);
  });

  test("accepted delivery review blocks PI continuation in the existing Provider Session", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider();
    const issue = completedIssue(db, "Accepted delivery", "session-original", "turn-original");
    const originCard = await buildIssueCompletionCard(db, issue.id);
    recordIssueCompletionCard(db, originCard, "test");
    updateIssue(db, issue.id, { status: "needs_user" });
    const request = createHumanReviewRequest(db, issue.id, {
      consequences: "真实 smoke 未执行",
      evidence_refs: [`completion-card:${originCard.fingerprint}`],
      kind: "acceptance",
      question: "是否接受当前离线实现？"
    });
    await reviewHumanIssue(db, issue.id, {
      action: "accept",
      comment: "同意，我来测试。",
      review_request_id: request.id,
      review_revision: request.revision
    });
    const card = await buildIssueCompletionCard(db, issue.id);

    const updated = await applyPiAcceptanceDecision(
      { database: db, providers: { codex: provider } },
      card,
      decision("continue_same_session", "仍需补充正式提交和真实 Provider 验证。")
    );

    expect(updated.status).toBe("done");
    expect(provider.inputs).toHaveLength(0);
    expect(listIssueRuns(db, issue.id)).toHaveLength(1);
    expect(db.sqlite.query<{ count: number }, [number]>(
      "select count(*) as count from issue_events where issue_id=? and type='issue.pi_human_acceptance_honored.v1'"
    ).get(issue.id)?.count).toBe(1);
  });

  test("continues in the same Provider Session and creates a new canonical Run", async () => {
    const db = await fixture();
    const provider = new ContinuingProvider("claude");
    const issue = completedIssue(db, "Continue delivery", "session-original", "turn-original", "claude");
    selectProviderDefaultProfile(db, issue.id, "claude");
    const card = await buildIssueCompletionCard(db, issue.id);
    const updated = await applyPiAcceptanceDecision(
      { database: db, providers: { claude: provider } },
      card,
      decision("continue_same_session", "补充 Node 22 下的完整回归并报告退出码。")
    );

    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]?.model).toBe("");
    expect(provider.inputs[0]).toMatchObject({
      issueId: issue.id,
      session: { provider: "claude", sessionId: "session-original", turnId: "turn-original" }
    });
    expect(provider.inputs[0]?.prompt).toContain("补充 Node 22 下的完整回归并报告退出码");
    expect(provider.inputs[0]?.prompt).toContain("不要因为任务是对话或没有仓库改动而使用 needs_user");
    expect(updated.status).toBe("in_progress");
    expect(listIssueRuns(db, issue.id)).toMatchObject([
      { attempt: 1, provider_session_id: "session-original", provider_turn_id: "turn-original" },
      { attempt: 2, provider_session_id: "session-original", provider_turn_id: "turn-next", status: "succeeded" }
    ]);
    expect(db.sqlite.query<{ count: number }, []>("select count(*) as count from issues").get()?.count).toBe(1);
  });

  for (const action of ["continue_same_session", "retry"] as const) {
    test(`${action} retains the original feature goal when PI wrongly requests a planning-only rollback`, async () => {
      const db = await fixture();
      const provider = action === "retry" ? new FreshSessionProvider() : new ContinuingProvider();
      const issue = completedIssue(db, "安全释放等待任务工作目录");
      const goal = "满足安全条件时释放目录；恢复时复核工作区。\n本批次只建 Issue，不启动。\n不自动 stash/reset/commit。";
      db.sqlite.run("update issues set description=? where id=?", [goal, issue.id]);
      const card = await buildIssueCompletionCard(db, issue.id);
      await applyPiAcceptanceDecision({ database: db, providers: { codex: provider } }, card,
        decision(action, "撤销本 Run 的全部实现，恢复为仅创建待办 Issue。"));
      const prompt = provider.inputs[0]?.prompt ?? "";
      expect(prompt).toContain(goal);
      expect(prompt).toContain("pre-dispatch planning state and is not a reason to undo this active Run");
      expect(prompt).toContain("PI follow-up instructions do not replace the original Issue goal");
      expect(prompt).toContain("A successful rollback or a clean workspace alone does not satisfy a feature implementation goal");
      expect(prompt).toContain("If substantive authorization is genuinely ambiguous, preserve the workspace and request a human decision");
      expect(getIssue(db, issue.id)?.status).toBe("in_progress");
      expect((await buildIssueCompletionCard(db, issue.id)).issue.goal).toBe(goal);
    });
  }
});
