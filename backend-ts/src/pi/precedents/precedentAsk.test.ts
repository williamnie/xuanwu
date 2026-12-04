import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import { readInboxAttention } from "../../http/work/commandCenterAttentionDetails.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { actionFamily } from "./actionFamily.ts";
import { respondPrecedentAsk } from "./precedentAsk.ts";

// 全部为构造数据。
const database = useTestDatabase("precedent-ask-");
const NOW = new Date("2026-12-03T10:00:00.000Z");
const MESSAGE = "昨晚推了 codex/a-page 和 codex/b-page，分支你收到没";

async function setup(decision: Record<string, unknown>, options: { text?: string; labels?: string[]; project?: string; kind?: string; before?: string } = {}) {
  const db = await database();
  insertProject(db);
  if (options.before) ingestInboxEvent(db, {
    type: "event", id: "m0", occurred_at: "2026-12-03T08:00:00.000Z", chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
    sender: { key: "me", name: "我" }, is_self: true, text: options.before, truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null
  }, { source: "im", selfIds: ["me"], now: NOW });
  const stored = ingestInboxEvent(db, {
    type: "event", id: "m1", occurred_at: "2026-12-03T09:50:00.000Z", chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
    sender: { key: "u1", name: "同事A" }, is_self: false, text: options.text ?? MESSAGE, truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null
  }, { source: "im", selfIds: ["me"], now: NOW });
  if (stored.status !== "stored") throw new Error(stored.status);
  (options.labels ?? Array(4).fill("部署到 Dev")).forEach((label, index) => db.sqlite.run(
    `insert into handling_cases (decision_id, inbox_chat_id, person_key, project_id, message_kind, excerpt, action_label, certainty, state, occurred_at, settled_at)
     values (?, ?, 'im:u1', ?, ?, '推好了', ?, 'observed', 'settled', ?, ?)`,
    [900 + index, stored.inboxChatId, options.project ?? "demo", options.kind ?? "deliver", label, new Date(NOW.getTime() - (index + 1) * 86_400_000).toISOString(), NOW.toISOString()]));
  const output = { decisions: [{ event_refs: [`e${stored.eventId}`], reason: "同事A问分支收到没", risk: "low", confidence: 0.95, ...decision }], summary: "分支" };
  await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, stored.inboxChatId)!, NOW), new AbortController().signal,
    { model: async () => ({ output, model: "fake" }), now: () => NOW, rules: { compiled: "", hash: "" } });
  return { db, id: listInboxDecisions(db, stored.inboxChatId, 5)[0]!.attention_item_id };
}
const CHECK_ONLY = { conclusion: "triage_issue", issue: { title: "核对两个分支是否收到，不部署", body: "核对", project_id: "demo", project_confidence: 0.9 } };
const DEPLOY = { conclusion: "triage_issue", issue: { title: "把两个分支部署到 Dev", body: "部署", project_id: "demo", project_confidence: 0.9 } };
const asks = (db: RunnerDatabase) => readInboxPersonalItems(db, NOW).filter((row) => row.inbox?.kind === "precedent_ask");
function deps() {
  const approved: Array<[string, boolean]> = [];
  return { approved, value: { approveProposal: async (id: string, _actor: string, start: boolean) => { approved.push([id, start]); return 77; } } };
}

test("action families ignore negated deployment", () => {
  expect(actionFamily("核对两个分支，不部署")).toBe("review");
  expect(actionFamily("合并并部署到 Dev")).toBe("deploy_dev");
  expect(actionFamily("部署到正式环境")).toBe("deploy_prod");
  expect(actionFamily("不处理")).toBe("none");
});

test("a decision that differs from the stable habit asks the user instead of creating the wrong task", async () => {
  const { db, id } = await setup(CHECK_ONLY);
  expect(listActionProposals(db)).toHaveLength(0);
  const [row] = asks(db);
  expect(String(row!.inbox!.title)).toContain("2 个分支");
  expect((row!.inbox!.choices as Array<{ id: string }>).map((choice) => choice.id)).toEqual(["do", "always", "original", "reply", "ask", "skip"]);
  const card = projectAppFeed(db, NOW).page.items.find((item) => item.type === "card" && item.card.id === `precedent-ask:${id}`);
  expect(card?.type === "card" && card.card.default_choice).toBe("do");
  expect(readInboxAttention(db, NOW).some((item) => (item.attention?.source_refs as Array<{ local_id: string }> | undefined)?.some((ref) => ref.local_id === String(id)))).toBe(false);
});

test("ignoring it or only drafting a reply also asks", async () => {
  expect(asks((await setup({ conclusion: "ignore", reason: "chitchat" })).db)).toHaveLength(1);
  expect(asks((await setup({ conclusion: "reply_draft", purpose: "确认收到", draft: "收到" })).db)).toHaveLength(1);
});

test("no question when the decision follows the habit, or the sender says otherwise", async () => {
  const same = await setup(DEPLOY);
  expect(asks(same.db)).toHaveLength(0);
  expect(listActionProposals(same.db)).toHaveLength(1);
  expect(asks((await setup({ conclusion: "ignore", reason: "notification" }, { text: "推了 codex/a-page，先别部署，我还要改" })).db)).toHaveLength(0);
});

test("without history and without a stated request the user picks from concrete options", async () => {
  const { db, id } = await setup(CHECK_ONLY, { labels: [] });
  expect(listActionProposals(db)).toHaveLength(0);
  const choices = asks(db)[0]!.inbox!.choices as Array<{ id: string; label: string }>;
  expect(choices.map((choice) => choice.id)).toEqual(["do", "do2", "original", "reply", "ask", "skip"]);
  expect(choices.slice(0, 2).map((choice) => choice.label)).toEqual(["合并并部署到 Dev", "审查代码"]);
  const d = deps();
  const result = await respondPrecedentAsk(db, d.value, id, "do2", "user:web", NOW);
  expect(result.choice).toBe("do2");
  expect((getActionProposal(db, result.proposal_id)!.actions[0]!.payload as { title: string }).title).toContain("审查代码");
  expect(db.sqlite.query("select action_label, outcome_source from handling_cases").all()).toEqual([{ action_label: "审查代码", outcome_source: "user_choice" }]);
});

test("a stated request is followed without asking, even without history", async () => {
  expect(asks((await setup(DEPLOY, { labels: [], text: "推了 codex/a-page，有时间上下 dev" })).db)).toHaveLength(0);
  expect(asks((await setup(CHECK_ONLY, { labels: [], text: "推了 codex/a-page，帮忙看下代码" })).db)).toHaveLength(0);
});

test("choosing the usual way creates and starts the task, and is remembered as a precedent", async () => {
  const { db, id } = await setup(CHECK_ONLY);
  const d = deps();
  const result = await respondPrecedentAsk(db, d.value, id, "do", "user:web", NOW);
  expect(result).toMatchObject({ choice: "do", issue_id: 77, needs_project: false });
  expect(d.approved).toEqual([[result.proposal_id, true]]);
  const payload = getActionProposal(db, result.proposal_id)!.actions[0]!.payload as { title: string; body: string; project_id: string };
  expect(payload.title).toContain("部署到 Dev");
  expect(payload.body).toContain("## 最终目的\n部署到 Dev（依据：用户在确认卡上亲自选的）");
  expect(payload.body).not.toContain("不部署");
  expect(payload.project_id).toBe("demo");
  expect(db.sqlite.query("select action_label, outcome_source from handling_cases where decision_id<900").all()).toEqual([{ action_label: "部署到 Dev", outcome_source: "user_choice" }]);
  expect(asks(db)).toHaveLength(0);
  await expect(respondPrecedentAsk(db, d.value, id, "do", "user:web", NOW)).rejects.toMatchObject({ status: 409 });
});

test("without a known project the task waits for the user to pick one", async () => {
  const { db, id } = await setup({ conclusion: "ignore", reason: "chitchat" }, { project: "" });
  const d = deps();
  expect(await respondPrecedentAsk(db, d.value, id, "do", "user:web", NOW)).toMatchObject({ needs_project: true, issue_id: 0 });
  expect(d.approved).toEqual([]);
});

test("asking the other side only drafts; skipping creates nothing; only a user may answer", async () => {
  const first = await setup(CHECK_ONLY);
  const d = deps();
  await expect(respondPrecedentAsk(first.db, d.value, first.id, "do", "pi", NOW)).rejects.toMatchObject({ status: 403 });
  const asked = await respondPrecedentAsk(first.db, d.value, first.id, "ask", "user:web", NOW);
  expect(getActionProposal(first.db, asked.proposal_id)).toMatchObject({ status: "proposed" });
  expect(getActionProposal(first.db, asked.proposal_id)!.actions[0]!.type).toBe("message.reply_draft");
  const second = await setup(CHECK_ONLY);
  await respondPrecedentAsk(second.db, d.value, second.id, "skip", "user:web", NOW);
  expect(listActionProposals(second.db)).toHaveLength(0);
  expect(d.approved).toEqual([]);
});

test("after the usual way fails to run, picking another choice does not reuse the failed task", async () => {
  const { db, id } = await setup(CHECK_ONLY);
  const failing = { approveProposal: async () => { throw new Error("offline"); } };
  await expect(respondPrecedentAsk(db, failing, id, "do", "user:web", NOW)).rejects.toThrow("offline");
  expect(asks(db)).toHaveLength(1);
  const result = await respondPrecedentAsk(db, deps().value, id, "original", "user:web", NOW);
  expect((getActionProposal(db, result.proposal_id)!.actions[0]!.payload as { title: string }).title).toBe("核对两个分支是否收到，不部署");
});

test("after the other side accepts, doing nothing asks first; production is never offered as always", async () => {
  const { db, id } = await setup({ conclusion: "ignore", reason: "chitchat" }, { text: "看了没问题，可以上正式", before: "8 个页面已部署到 Dev（codex/a-page），请验证", kind: "confirm", labels: Array(4).fill("上线到正式环境") });
  const [row] = asks(db);
  expect(String(row!.inbox!.title)).toContain("没问题了");
  expect((row!.inbox!.choices as Array<{ id: string }>).map((choice) => choice.id)).toEqual(["do", "reply", "ask", "skip"]);
  const result = await respondPrecedentAsk(db, deps().value, id, "do", "user:web", NOW);
  const payload = getActionProposal(db, result.proposal_id)!.actions[0]!.payload as { title: string; body: string };
  expect(payload.body).toContain("只处理对方验收过的内容");
  expect(payload.title).toContain("codex/a-page");
  expect(payload.body.match(/external_event:/g)).toHaveLength(2);
});
