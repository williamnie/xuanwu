import { expect, test } from "bun:test";
import { createPendingPiAction } from "../../pi/actions/actionEngine.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listUserProjectConfirmations } from "../../db/repositories/inbox/inboxProjectConfirmations.ts";
import { bindingFixture, issueProposal } from "../../pi/inbox/projectBindingSuggestion.testFixture.ts";
import { decideAppCard } from "./appDecisions.ts";

const setup = bindingFixture("app-proposal-decision-");

function inboxCard(f: Awaited<ReturnType<typeof setup>>) {
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.id.startsWith("inbox:"));
  if (item?.type !== "card") throw new Error("missing inbox card");
  return item.card;
}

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

test("App 修改后自动建 issue 以及已有相同审计的旧记录均不算用户确认", async () => {
  const f = await setup();
  const proposal = issueProposal(f);
  const card = inboxCard(f);
  await decideAppCard({ ...f.context, revisionModel: async () => ({ output: { title: "新标题" } }) }, card.id, {
    decision: "request_changes", expected_updated_at: card.updated_at, instruction: "改标题"
  });
  expect(getActionProposal(f.db, proposal.id)).toMatchObject({ approved_by: "inbox_autonomy", status: "approved" });
  f.db.sqlite.run("update pi_action_proposals set approved_by='user:mobile' where id=?", [proposal.id]);
  expect(listUserProjectConfirmations(f.db, f.chats["chat-a"]!)).toEqual([]);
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
