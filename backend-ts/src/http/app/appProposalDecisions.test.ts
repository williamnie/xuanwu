import { expect, test } from "bun:test";
import { createPendingPiAction } from "../../pi/actions/actionEngine.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getInboxTriageAnnotation } from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { listBrainEvents } from "../../pi/brain/brainLedger.ts";
import { approveAsUser, issueProposal } from "../pi/inboxIssueProposal.testFixture.ts";
import { autonomyFixture, SOURCE } from "../pi/piInboxAutonomy.testFixture.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { decideAppCard } from "./appDecisions.ts";
import { createSkillCandidate, listSkillCandidates } from "../../skills/business/skillCandidates.ts";

const setup = autonomyFixture("app-proposal-decision-");

function inboxCard(f: Awaited<ReturnType<typeof setup>>) {
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.id.startsWith("inbox:"));
  if (item?.type !== "card") throw new Error("missing inbox card");
  return item.card;
}

test.each(["handled", "ignore"] as const)("手机关闭提案时按原因 %s 记账和标注", async reason => {
  const f = await setup();
  const proposal = issueProposal(f);
  const card = inboxCard(f);
  const response = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {
    method: "POST", json: { decision: "reject", reason, expected_updated_at: card.updated_at }
  });
  expect(response.status).toBe(200);
  expect(getActionProposal(f.db, proposal.id)?.decision_reason).toBe(`user_${reason}`);
  const events = listBrainEvents(f.db, { origin: "owner_decision" });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    kind: reason === "handled" ? "closed" : "rejected", subject_ref: `proposal:${proposal.id}`,
    detail: { channel: "mobile", reason }
  });
  const annotation = getInboxTriageAnnotation(f.db, 1);
  if (reason === "handled") expect(annotation).toBeNull();
  else expect(annotation).toMatchObject({ expected_conclusion: "ignore", predicted_conclusion: "triage_issue" });
});

test("App 返回实际执行失败原因，卡片保留待批且不记成功回执", async () => {
  const f = await setup();
  const proposal = issueProposal(f, "missing");
  const card = inboxCard(f);
  const response = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {
    method: "POST", json: { decision: "approve", expected_updated_at: card.updated_at }
  });
  expect(response.status).toBe(422);
  expect(response.body.message).toContain("资源不存在");
  expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
  expect(f.db.sqlite.query("select id from pi_action_events where event_type='app.card_decision'").all()).toHaveLength(0);
});

test("App 修改后自动建 issue 记录自动执行身份", async () => {
  const f = await setup();
  const proposal = issueProposal(f);
  const card = inboxCard(f);
  await decideAppCard({ ...f.context, revisionModel: async () => ({ output: { title: "新标题" } }) }, card.id, {
    decision: "request_changes", expected_updated_at: card.updated_at, instruction: "改标题"
  });
  expect(getActionProposal(f.db, proposal.id)).toMatchObject({ approved_by: "inbox_autonomy", status: "approved" });
});

test("App 从 Gate 待批卡批准创建失败，同样返回原因", async () => {
  const f = await setup();
  const created = createPendingPiAction(f.db, { source: "action_proposal" }, {
    actionType: "issue.create", projectID: "missing", payload: { project_id: "missing", title: "Repair", status: "triage" },
    riskOverride: { requiresConfirmation: true, riskLevel: "low" }
  }) as { action_id: string };
  const id = `action:${created.action_id}`;
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.id === id);
  if (item?.type !== "card") throw new Error("missing Gate card");
  const response = await f.call(`/api/app/cards/${encodeURIComponent(id)}/decision`, {
    method: "POST", json: { decision: "approve", expected_updated_at: item.card.updated_at }
  });
  expect(response.status).toBe(422);
  expect(response.body.message).toContain("资源不存在");
  expect(f.db.sqlite.query("select id from pi_action_events where event_type='app.card_decision'").all()).toHaveLength(0);
});

test("手机删除候选技能不要求分拣原因", async () => {
  const f = await setup();
  const { proposal } = createSkillCandidate(f.db, {
    skill_id: "deploy-order", origin: "user",
    skill_md: "---\nname: deploy-order\ndescription: 有人请我上线时按固定步骤发布\n---\n先确认环境再发布。\n",
    actions_json: JSON.stringify({
      schema_version: "xw.skill-actions.v1", trigger: { summary: "有人请我上线服务", people: [{ source: SOURCE, sender_key: "u-alice", label: "Alice" }], chats: [] },
      params: {}, commands: [{ id: "deploy", argv: ["echo", "ok"], cwd: "~" }], replies: [], limits: { on_duty_only: false }
    })
  });
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.subject_ref.id === proposal.id);
  if (item?.type !== "card") throw new Error("missing skill candidate card");
  const response = await f.call(`/api/app/cards/${encodeURIComponent(item.card.id)}/decision`, {
    method: "POST", json: { decision: "reject", expected_updated_at: item.card.updated_at }
  });
  expect(response.status).toBe(200);
  expect(listSkillCandidates(f.db)[0]).toMatchObject({ status: "deleted" });
});

test("网页上批准收件箱建单提案即入队开工，不停在 triage", async () => {
  const f = await setup();
  const proposal = issueProposal(f);
  await approveAsUser(f, proposal.id);
  const issueId = getActionProposal(f.db, proposal.id)!.actions[0]!.result!.id;
  expect(f.db.sqlite.query("select status from issues where id=?").get(issueId as number)).toEqual({ status: "todo" });
  const control = f.db.sqlite.query<{ payload: string }, [number]>(
    "select payload from issue_events where issue_id=? and type='issue.lifecycle_control.v1'"
  ).get(issueId as number);
  expect(JSON.parse(control!.payload)).toMatchObject({ before_status: "triage", after_status: "todo", operation: "enqueue" });
});

test("项目待定的建单提案在 App/桌宠上提供项目选项，选定后成功建单并入队", async () => {
  const f = await setup();
  const projectId = listProjects(f.db)[0]!.id;
  const proposal = issueProposal(f, "");
  f.db.sqlite.run("update inbox_decisions set project_id='' where proposal_id=?", [proposal.id]);
  const card = inboxCard(f);
  expect(card.choices?.some(choice => choice.id === `project:${projectId}`)).toBe(true);

  const missingChoice = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {
    method: "POST", json: { decision: "approve", expected_updated_at: card.updated_at }
  });
  expect(missingChoice.status).toBe(400);
  expect(missingChoice.body.message).toContain("请先选择项目");
  expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");

  const picked = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {
    method: "POST", json: { decision: "approve", choice_id: `project:${projectId}`, expected_updated_at: card.updated_at }
  });
  expect(picked.status).toBe(200);
  const approved = getActionProposal(f.db, proposal.id)!;
  expect(approved.status).toBe("approved");
  expect(approved.actions[0]?.payload.project_id).toBe(projectId);
  const issueId = approved.actions[0]?.result?.id as number;
  expect(f.db.sqlite.query("select project_id, status from issues where id=?").get(issueId)).toEqual({
    project_id: projectId, status: "todo"
  });
  expect(f.db.sqlite.query("select project_id from inbox_decisions where proposal_id=?").get(proposal.id)).toEqual({
    project_id: projectId
  });
});
