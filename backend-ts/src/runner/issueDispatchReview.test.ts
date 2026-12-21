import { afterEach, describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../db/database.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { createIssueComment, listIssueEvents } from "../db/repositories/issueEvents.ts";
import { peekNextReadyIssue } from "../db/repositories/issueQueue.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";
import { getProject } from "../db/repositories/projects.ts";
import { approveActionProposal, createActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { INBOX_AUTONOMY_ACTOR } from "../http/pi/piInboxAutonomyExecution.ts";
import { FACT_NOTICE_ACTOR } from "../pi/matters/factNotice.ts";
import {
  AUTOMATED_PROPOSAL_APPROVERS,
  DISPATCH_REVIEW_EVENT,
  dispatchReviewPending,
  markDispatchReviewerActive,
  resetDispatchReviewerForTest
} from "../domain/work/dispatchReview.ts";
import { dispatchReviewPrompt, parseDispatchReview, type PiDispatchReviewResult } from "../pi/issues/issueDispatchReview.ts";
import { useTestDatabase } from "../testing/harness.ts";
import { dispatchReviewCandidates, runIssueDispatchReviewOnce } from "./issueDispatchReviewCoordinator.ts";
import { buildIssuePromptForTest } from "./projectLoop.ts";

const fixtureDatabase = useTestDatabase();

afterEach(() => resetDispatchReviewerForTest());

describe("PI pre-dispatch review", () => {
  test("does not gate the queue while no reviewer is running", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { project_id: "demo", status: "todo", title: "Plain" });
    expect(dispatchReviewPending(db, issue)).toBe(false);
    expect(peekNextReadyIssue(db, "demo")?.id).toBe(issue.id);
  });

  test("holds the first Run until PI reviews the current body, then hands verified notes to the executor", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { description: "在 contactDelivery.ts 改每日拦截", project_id: "demo", status: "todo", title: "默认不限次数" });
    markDispatchReviewerActive();
    expect(peekNextReadyIssue(db, "demo")).toBeNull();
    expect(dispatchReviewCandidates(db).map((candidate) => candidate.id)).toEqual([issue.id]);

    const requests: unknown[] = [];
    const result = await runIssueDispatchReviewOnce({
      database: db,
      review: async (request) => {
        requests.push(request);
        return ready(["PI 核对：每日拦截实际在 ownerNotificationPolicy.ts，按此处实现"]);
      }
    });

    expect(result).toEqual({ failed: 0, held: 0, ready: 1, reviewed: 1 });
    expect(requests).toEqual([{ issue_id: issue.id, fingerprint: expect.any(String) }]);
    expect(peekNextReadyIssue(db, "demo")?.id).toBe(issue.id);
    const prompt = buildIssuePromptForTest(getProject(db, "demo")!, getIssue(db, issue.id)!, db);
    expect(prompt).toContain("## PI pre-dispatch review");
    expect(prompt).toContain("每日拦截实际在 ownerNotificationPolicy.ts");
  });

  test("a changed body needs a fresh review", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { description: "v1", project_id: "demo", status: "todo", title: "Body" });
    markDispatchReviewerActive();
    await runIssueDispatchReviewOnce({ database: db, review: async () => ready([]) });
    expect(dispatchReviewPending(db, getIssue(db, issue.id)!)).toBe(false);
    updateIssue(db, issue.id, { description: "v2" });
    expect(dispatchReviewPending(db, getIssue(db, issue.id)!)).toBe(true);
  });

  test("a real decision moves the Issue back to triage; re-enqueueing passes the human comment to the executor", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { description: "停写旧日志", project_id: "demo", status: "todo", title: "精简日志" });
    markDispatchReviewerActive();
    const result = await runIssueDispatchReviewOnce({
      database: db,
      review: async () => ({ valid: true, raw_text: "", review: {
        verdict: "hold", rationale: "手机实时时间线仍读旧日志", notes: ["appRunEntries.ts 从 issue.log 生成实时条目"],
        user_question: "这项工作要减少运行日志。手机进行中的时间线仍依赖这些日志，直接停写会让它们消失。是否把手机实时时间线的迁移纳入本次？",
        recommendation: "纳入本次，先迁手机读取再停写，避免功能回退。"
      } })
    });

    expect(result.held).toBe(1);
    const held = getIssue(db, issue.id)!;
    expect(held.status).toBe("triage");
    const comments = listIssueEvents(db, issue.id, { types: ["issue.comment"] });
    expect(comments.at(-1)?.payload).toContain("PI 建议：纳入本次");

    createIssueComment(db, issue.id, { author: "user", body: "同意纳入，先迁手机读取" });
    updateIssue(db, issue.id, { status: "todo" });
    const requeued = getIssue(db, issue.id)!;
    expect(dispatchReviewPending(db, requeued)).toBe(false);
    const prompt = buildIssuePromptForTest(getProject(db, "demo")!, requeued, db);
    expect(prompt).toContain("同意纳入，先迁手机读取");
    expect(prompt).toContain("appRunEntries.ts 从 issue.log 生成实时条目");
  });

  test("repeated review failures release the Issue instead of creating a new stall", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { project_id: "demo", status: "todo", title: "Flaky reviewer" });
    markDispatchReviewerActive();
    const failing = async (): Promise<PiDispatchReviewResult> => { throw new Error("worker offline"); };
    await runIssueDispatchReviewOnce({ database: db, review: failing });
    expect(dispatchReviewPending(db, getIssue(db, issue.id)!)).toBe(true);
    await runIssueDispatchReviewOnce({ database: db, review: failing });
    expect(dispatchReviewPending(db, getIssue(db, issue.id)!)).toBe(false);
    expect(listIssueEvents(db, issue.id, { types: [DISPATCH_REVIEW_EVENT] })).toHaveLength(0);
  });

  test("only skill-run or owner-approved proposal deploy Issues from chat skip pre-dispatch review", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    markDispatchReviewerActive();
    // 同事口头提的普通需求照常审查（即使来自收件箱提案）。
    const request = createIssue(db, {
      project_id: "demo",
      source_turn_id: "inbox_chat:39",
      source_excerpt: "proposal:inbox-triage-100-1\nexternal_event:4",
      status: "todo",
      title: "修复导出按钮"
    });
    expect(dispatchReviewPending(db, request)).toBe(true);
    db.sqlite.run("update issues set status='cancelled' where id=?", [request.id]);
    const issue = createIssue(db, {
      project_id: "demo",
      source_turn_id: "inbox_chat:39",
      source_excerpt: "skill_run:action-1\nexternal_event:5",
      status: "todo",
      title: "部署 AI Ad Maker 落地页到 DEV"
    });
    expect(dispatchReviewPending(db, issue)).toBe(false);
    expect(dispatchReviewCandidates(db)).toEqual([]);
    expect(peekNextReadyIssue(db, "demo")?.id).toBe(issue.id);
    db.sqlite.run("update issues set status='cancelled' where id=?", [issue.id]);

    // 分拣提案建的部署单：主人亲手批准才免审；放权自动批准、未批准、回滚类仍审查（标题来自别人的消息，不可信）。
    const proposalIssue = (id: string, approver: string | null, title: string) => {
      createActionProposal(db, {
        id, origin: "inbox", skill_run_id: "inbox", source_item_ids: ["inbox_chat:2"], summary: title, confidence: 1,
        actions: [{ id: "a1", type: "issue.create", risk: "medium", requires_approval: true, confidence: 1, rationale: "", summary: title, evidence_refs: [], payload: { title } }]
      });
      if (approver) approveActionProposal(db, id, approver);
      return createIssue(db, {
        project_id: "demo", source_turn_id: "inbox_chat:2", source_excerpt: `proposal:${id}\nexternal_event:8694`, status: "todo", title
      });
    };
    for (const [id, approver, title] of [
      ["inbox-triage-1762-2", INBOX_AUTONOMY_ACTOR, "将 MOVO 官网发布到正式环境"],
      ["inbox-triage-1762-3", null, "将 MOVO 官网发布到正式环境"],
      ["inbox-triage-1762-4", "user", "回滚 MOVO 官网到上周版本"]
    ] as const) {
      const gated = proposalIssue(id, approver, title);
      expect(dispatchReviewPending(db, gated)).toBe(true);
      db.sqlite.run("update issues set status='cancelled' where id=?", [gated.id]);
    }
    const proposalDeploy = proposalIssue("inbox-triage-1762-1", "user:mobile", "将 MOVO 官网西班牙语页面发布到正式环境");
    expect(dispatchReviewPending(db, proposalDeploy)).toBe(false);
    expect(dispatchReviewCandidates(db)).toEqual([]);
    expect(peekNextReadyIssue(db, "demo")?.id).toBe(proposalDeploy.id);
  });

  test("automated proposal approvers match the autonomy and fact-notice actors", () => {
    expect([...AUTOMATED_PROPOSAL_APPROVERS].sort()).toEqual([FACT_NOTICE_ACTOR, INBOX_AUTONOMY_ACTOR].sort());
  });

  test("recurring schedule Issues skip the review", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, { project_id: "demo", status: "todo", title: "每日巡检 11-17" },
      { createdEventPayload: { automation_id: "auto-1", automation_run_id: "run-1", source: "recurring_schedule" } });
    markDispatchReviewerActive();
    expect(dispatchReviewPending(db, issue)).toBe(false);
    expect(dispatchReviewCandidates(db)).toEqual([]);
  });

  test("waits for dependencies so the review sees upstream code", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const upstream = createIssue(db, { project_id: "demo", status: "todo", title: "Upstream" });
    createIssue(db, {
      depends_on_issue_ids: [upstream.id], description: `迁移读取方\n\n## 依赖\n\n- Issue #${upstream.id}`,
      project_id: "demo", status: "todo", title: "Downstream"
    });
    expect(dispatchReviewCandidates(db).map((candidate) => candidate.id)).toEqual([upstream.id]);
  });

  test("re-enqueueing after a hold without human comments omits stale hold notes from the executor prompt", async () => {
    const db = await fixtureDatabase();
    seedProject(db, "demo");
    const issue = createIssue(db, {
      description: "评估改动影响", project_id: "demo", source_turn_id: "inbox_chat:10", status: "todo", title: "评估改动"
    });
    markDispatchReviewerActive();
    await runIssueDispatchReviewOnce({
      database: db,
      review: async () => ({ valid: true, raw_text: "", review: {
        verdict: "hold", rationale: "未提供提交信息",
        notes: ["仓库搜索只能找到多处实现，无法识别具体改动。"],
        user_question: "请确认具体提交范围？",
        recommendation: "先提供提交范围"
      } })
    });

    updateIssue(db, issue.id, { status: "todo" });
    const requeued = getIssue(db, issue.id)!;
    expect(dispatchReviewPending(db, requeued)).toBe(false);
    const prompt = buildIssuePromptForTest(getProject(db, "demo")!, requeued, db);
    expect(prompt).not.toContain("## PI pre-dispatch review");
    expect(prompt).not.toContain("无法识别具体改动");
    expect(prompt).toContain("external chat");
    expect(prompt).toContain("Address your final message to the owner, not the external sender");
  });

  test("hold must carry a plain question; the prompt forbids holding just because the body says stop", () => {
    expect(parseDispatchReview(JSON.stringify({ verdict: "hold", rationale: "x", notes: [] }))).toBeNull();
    expect(parseDispatchReview(JSON.stringify({ verdict: "ready", rationale: "ok", notes: ["PI 核对：路径正确"] }))?.verdict).toBe("ready");
    const prompt = dispatchReviewPrompt({ issue: { id: 1, title: "t", description: "d" }, dependencies: [] }, "zh-CN");
    expect(prompt).toContain("Do not hold because the body says to stop on mismatch");
    expect(prompt).toContain("a done dependency proves only its own acceptance");
    expect(prompt).toContain("## Deviation authority");
  });
});

function ready(notes: string[]): PiDispatchReviewResult {
  return { valid: true, raw_text: "", review: { verdict: "ready", rationale: "正文与代码一致", notes } };
}

function seedProject(db: RunnerDatabase, id: string): void {
  const timestamp = "2026-01-01T00:00:00Z";
  db.sqlite.run(
    "insert into projects (id, name, cwd, created_at, updated_at, auto_run) values (?, ?, ?, ?, ?, 0)",
    [id, id, `/tmp/${id}-${crypto.randomUUID()}`, timestamp, timestamp]
  );
}
