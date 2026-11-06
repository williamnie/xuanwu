import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { findAutonomyRule, getAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getInboxTriageAnnotation } from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { audits, autonomyFixture, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

useProcessTimeZone("Asia/Shanghai");

// 关掉 Inbox 提案时的原因：已处理 / 改了再建不算驳回；驳回原因写成分拣标注。全部为构造数据。
const setup = autonomyFixture("xuanwu-proposal-close-");

/** 一个来自分拣结论的 triage issue 提案，带回结论（triage run）以便写标注。 */
async function triageIssue(f: AutonomyFixture, projectId = "") {
  const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
  const run = createInboxTriageRun(f.db, {
    inbox_chat_id: f.chats["chat-a"]!, first_event_id: f.ids.a2!, last_event_id: f.ids.a2!, trigger: "auto", prompt_version: "test"
  });
  createInboxDecision(f.db, {
    triage_run_id: run.id, inbox_chat_id: f.chats["chat-a"]!, conclusion: "triage_issue", event_ids: [f.ids.a2!],
    project_id: projectId, proposal_id: proposal.id
  });
  // 先让会话级规则存在并攒一次批准，便于看 streak 是否被清零。
  await runInboxProposalAutonomy(f.context, f.inboxProposal({ type: "issue.create", event: "a2" }).id);
  const rule = findAutonomyRule(f.db, { action_type: "issue.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) })!;
  await f.call(`/api/pi/action-proposals/${f.inboxProposal({ type: "issue.create", event: "a2" }).id}/approve`, { method: "POST", json: {} });
  return { proposal, run, rule: getAutonomyRule(f.db, rule.id)! };
}

function close(f: AutonomyFixture, id: string, json: Record<string, unknown>) {
  return f.call(`/api/pi/action-proposals/${id}/reject`, { method: "POST", json });
}

describe("closing an inbox proposal with a reason", () => {
  test("handled is not a rejection: streak and auto rules are untouched, no annotation", async () => {
    const f = await setup();
    const { proposal, run, rule } = await triageIssue(f);
    expect(rule.streak).toBe(1);
    expect((await close(f, proposal.id, { reason_code: "handled" })).status).toBe(200);
    expect(getActionProposal(f.db, proposal.id)).toMatchObject({ status: "rejected", decision_reason: "user_handled" });
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ streak: 1, rejected_count: 0 });
    expect(getInboxTriageAnnotation(f.db, run.id)).toBeNull();
    expect(audits(f.db, "inbox.proposal_closed").map((event) => event.reason)).toEqual(["handled"]);
  });

  test("edited with a different project records a project correction without counting a rejection", async () => {
    const f = await setup();
    const { proposal, run, rule } = await triageIssue(f);
    expect((await close(f, proposal.id, { reason_code: "edited", project_id: "demo-project", work_id: "work-42" })).status).toBe(200);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ streak: 1, rejected_count: 0 });
    expect(getInboxTriageAnnotation(f.db, run.id)).toMatchObject({
      expected_conclusion: "triage_issue", expected_project: "demo-project", predicted_conclusion: "triage_issue", event_ids: [f.ids.a2!]
    });
    expect(JSON.parse(audits(f.db, "inbox.proposal_closed")[0]!.payload_json)).toMatchObject({ reason_code: "edited", work_id: "work-42" });
  });

  test("edited keeping the same project writes no annotation", async () => {
    const f = await setup();
    const { proposal, run } = await triageIssue(f, "demo-project");
    expect((await close(f, proposal.id, { reason_code: "edited", project_id: "demo-project" })).status).toBe(200);
    expect(getInboxTriageAnnotation(f.db, run.id)).toBeNull();
  });

  test("a rejection reason counts as a rejection and becomes the expected conclusion", async () => {
    const f = await setup();
    const { proposal, run, rule } = await triageIssue(f);
    expect((await close(f, proposal.id, { reason_code: "todo", note: "记成待办就行" })).status).toBe(200);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ streak: 0, rejected_count: 1 });
    expect(getActionProposal(f.db, proposal.id)?.decision_reason).toBe("user_todo: 记成待办就行");
    expect(getInboxTriageAnnotation(f.db, run.id)).toMatchObject({
      expected_conclusion: "todo", predicted_conclusion: "triage_issue", note: "记成待办就行"
    });
  });

  test("other needs a note and unknown codes are refused", async () => {
    const f = await setup();
    const { proposal, run } = await triageIssue(f);
    expect((await close(f, proposal.id, { reason_code: "other" })).status).toBe(400);
    expect((await close(f, proposal.id, { reason_code: "nope" })).status).toBe(400);
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
    expect((await close(f, proposal.id, { reason_code: "other", note: "这人在开玩笑" })).status).toBe(200);
    expect(getInboxTriageAnnotation(f.db, run.id)).toBeNull();
    expect(JSON.parse(audits(f.db, "inbox.proposal_closed")[0]!.payload_json)).toMatchObject({ reason_code: "other", note: "这人在开玩笑" });
  });
});
