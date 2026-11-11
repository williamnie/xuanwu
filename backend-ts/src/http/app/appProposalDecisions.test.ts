import { expect, test } from "bun:test";
import { createPendingPiAction } from "../../pi/actions/actionEngine.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listUserProjectConfirmations } from "../../db/repositories/inbox/inboxProjectConfirmations.ts";
import { approveAsUser, bindingFixture, bindingSuggestions, issueProposal } from "../../pi/inbox/projectBindingSuggestion.testFixture.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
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

async function raiseBindingSuggestion(f: Awaited<ReturnType<typeof setup>>) {
  for (let i = 0; i < 2; i++) await approveAsUser(f, issueProposal(f).id);
  const [suggestion] = bindingSuggestions(f, "new");
  if (!suggestion) throw new Error("no binding suggestion");
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.id === `binding:${suggestion.id}`);
  if (item?.type !== "card") throw new Error("missing binding card");
  return { suggestion, card: item.card };
}

test("T6.2：绑定提示在手机上是一张「绑定 / 不用了 / 稍后」卡，绑定后会话归到项目", async () => {
  const f = await setup();
  const { suggestion, card } = await raiseBindingSuggestion(f);
  expect(card).toMatchObject({ kind: "decide", label: "要你定 · 绑定项目", headline: "把「chat-a-label」绑定到项目 Demo？", primary: { label: "绑定", decision: "approve" } });
  expect(card.subject_ref).toEqual({ type: "project_binding_suggestion", id: String(suggestion.id) });
  expect(card.secondary).toEqual([{ label: "不用了", decision: "reject" }, { label: "稍后", decision: "snooze" }]);
  expect(card.body).toContain("以后这个会话的工程活都归这个项目");
  expect(card.body).not.toContain("绑定到项目 Demo？");
  const response = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {
    method: "POST", json: { decision: "approve", expected_updated_at: card.updated_at }
  });
  expect(response.status).toBe(200);
  expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "user_bound", project_id: "demo-project" });
  expect(bindingSuggestions(f, "new").map(item => item.id)).not.toContain(suggestion.id);
  expect(projectAppFeed(f.db).page.items.some(item => item.type === "card" && item.card.id === card.id)).toBe(false);
});

test("T6.2：绑定提示点「稍后」只是暂时收起，不绑定", async () => {
  const f = await setup();
  const { card } = await raiseBindingSuggestion(f);
  await decideAppCard(f.context, card.id, { decision: "snooze", expected_updated_at: card.updated_at });
  expect(projectAppFeed(f.db).page.items.some(item => item.type === "card" && item.card.id === card.id)).toBe(false);
  expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "none" });
});

test("T6.2：手机上点「不用了」不问分拣原因，只关掉提示、不绑定", async () => {
  const f = await setup();
  const { suggestion, card } = await raiseBindingSuggestion(f);
  await decideAppCard(f.context, card.id, { decision: "reject", expected_updated_at: card.updated_at });
  expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "none" });
  expect(bindingSuggestions(f, "new").map(item => item.id)).not.toContain(suggestion.id);
  expect(projectAppFeed(f.db).page.items.some(item => item.type === "card" && item.card.id === card.id)).toBe(false);
});
