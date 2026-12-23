import { expect, test } from "bun:test";
import { projectAppFeed } from "../../app/feedProjection.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import { apiClient, useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { supersedeDraftsOnSelfReply } from "../inbox/selfReplySupersede.ts";
import { listTodos } from "../inbox/todos.ts";
import type { TriageModel, TriageModelRequest } from "../inbox/triageRunner.ts";
import { createMatter, linkEntity } from "./matterStore.ts";
import { offerOwnerTodos } from "./ownerPromises.ts";

// 全部为构造数据。
const open = useTestDatabase("owner-promises-");
const SAID = "能写的都写了，今天得跟小周把页面定下来";
const TODO = "跟小周定下页面";
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

function message(db: RunnerDatabase, text: string, at: string, self = false): number {
  const result = ingestInboxEvent(db, {
    type: "event", id: `m${Math.random()}`, occurred_at: at, chat: { key: "chat-zhang", type: "direct", label: "张三" }, thread_key: "",
    sender: self ? { key: "u-self", name: "李雷" } : { key: "u-zhang", name: "张三" }, is_self: self, text, truncated: false, reply_target: {}, hints: {}, url: null
  }, { source: "dingtalk", selfIds: ["u-self"], now: new Date(at) });
  if (result.status !== "stored") throw new Error(result.status);
  return result.eventId;
}

/** 对方问了一句，玄武起草了回复，主人没用草稿、自己回了。 */
function ownerReplied(db: RunnerDatabase, text = SAID, minute = 5) {
  const askedAt = minutesAgo(minute + 10);
  const asked = message(db, "页面进度怎么样了", askedAt);
  const chatId = db.sqlite.query<{ id: number }, [number]>("select inbox_chat_id as id from external_events where id=?").get(asked)!.id;
  const matter = createMatter(db, { title: "页面进度", originKind: "inbox_proposal" });
  const draft = `draft-${asked}`;
  createActionProposal(db, { id: draft, origin: "inbox", skill_run_id: "triage:1", source_item_ids: [`inbox_chat:${chatId}`], evidence_refs: [`external_event:${asked}`],
    summary: "回复进度", actions: [{ type: "message.reply_draft", requires_approval: true, payload: { draft: "还在做" } }] });
  linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: draft, role: "draft" });
  const at = minutesAgo(minute);
  message(db, text, at, true);
  supersedeDraftsOnSelfReply(db, chatId, at, { content: text, actor: "李雷" });
  return { matterId: matter.id };
}

function model(todo = TODO, patch: Record<string, unknown> = {}) {
  const calls: TriageModelRequest[] = [];
  const run: TriageModel = async (request) => { calls.push(request); return { output: { quote: "今天得跟小周把页面定下来", doer: "me", state: "pending", todo, ...patch } }; };
  return { calls, run };
}
const offers = (db: RunnerDatabase) => readInboxPersonalItems(db).filter((item) => item.inbox?.kind === "todo_offer");

test("something the owner promised in a chat becomes one offer, and each reply is checked once", async () => {
  const db = await open();
  const { matterId } = ownerReplied(db);
  const { calls, run } = model();
  expect(await offerOwnerTodos(db, { model: run })).toBe(1);
  expect(await offerOwnerTodos(db, { model: run })).toBe(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.userPrompt).toContain("页面进度怎么样了");
  const [item] = offers(db);
  expect(item!.inbox).toMatchObject({ title: TODO, quote: SAID, chat: { label: "张三" } });
  const card = projectAppFeed(db).page.items.flatMap((entry) => entry.type === "card" && entry.card.id.startsWith("todo-offer:") ? [entry.card] : [])[0]!;
  expect(card).toMatchObject({ kind: "decide", headline: TODO, matter_id: matterId, primary: { decision: "approve" }, secondary: [{ decision: "reject" }] });
  expect(card.body).toContain("张三");
  // 点之前不建待办。
  expect(listTodos(db).open).toEqual([]);
});

test("nothing is offered for a reply that promises nothing, a failed check, or something already on the list", async () => {
  const db = await open();
  ownerReplied(db, SAID, 30);
  expect(await offerOwnerTodos(db, { model: model("", { doer: "other" }).run })).toBe(0);
  ownerReplied(db, SAID, 20);
  let tries = 0;
  const failing: TriageModel = async () => { tries += 1; throw new Error("model down"); };
  await offerOwnerTodos(db, { model: failing });
  await offerOwnerTodos(db, { model: failing });
  expect(tries).toBe(1);
  ownerReplied(db, SAID, 10);
  expect(await offerOwnerTodos(db, { model: model().run })).toBe(1);
  ownerReplied(db, SAID, 5);
  const again = model();
  expect(await offerOwnerTodos(db, { model: again.run })).toBe(0);
  expect(again.calls[0]!.userPrompt).toContain(TODO);
  expect(offers(db)).toHaveLength(1);
});

test("a reply is left alone for a minute, and old ones are not dug up", async () => {
  const db = await open();
  ownerReplied(db, SAID, 0.2);
  ownerReplied(db, SAID, 13 * 60);
  const { calls, run } = model();
  expect(await offerOwnerTodos(db, { model: run })).toBe(0);
  expect(calls).toHaveLength(0);
  expect(await offerOwnerTodos(db, { model: run, now: new Date(Date.now() + 2 * 60_000) })).toBe(1);
});

test("saying yes on the web saves a real to-do once; only the owner can answer", async () => {
  const db = await open();
  ownerReplied(db);
  await offerOwnerTodos(db, { model: model().run });
  const id = offers(db)[0]!.inbox!.attention_item_id;
  const api = apiClient(createDefaultRouter({ database: db }));
  const path = `/api/pi/inbox/todo-offers/${id}/respond`;
  const user = { "x-runner-actor": "user:web" };
  expect((await api.post(path, { accept: "yes" }, user)).status).toBe(400);
  expect((await api.post(path, { accept: true }, { "x-runner-actor": "pi" })).status).toBeGreaterThanOrEqual(400);
  expect(listTodos(db).open).toEqual([]);
  expect((await api.post(path, { accept: true }, user)).status).toBe(200);
  expect((await api.post(path, { accept: true }, user)).status).toBe(409);
  expect(listTodos(db).open).toMatchObject([{ title: TODO, summary: SAID, status: "open", chat: { label: "张三" } }]);
  expect(offers(db)).toEqual([]);
});

test("the phone and the pet answer through the normal card route: no closes it without a reason or a to-do", async () => {
  const db = await open();
  ownerReplied(db);
  await offerOwnerTodos(db, { model: model().run });
  const api = apiClient(createDefaultRouter({ database: db }));
  const card = () => projectAppFeed(db).page.items.flatMap((entry) => entry.type === "card" && entry.card.id.startsWith("todo-offer:") ? [entry.card] : [])[0];
  const decide = (decision: string, extra = {}) => api.post(`/api/app/cards/${encodeURIComponent(card()!.id)}/decision`, { ...extra, decision, expected_updated_at: card()!.updated_at });
  const response = await decide("reject");
  expect(response.status).toBeLessThan(300);
  expect(card()).toBeUndefined();
  expect(listTodos(db).open).toEqual([]);

  ownerReplied(db, SAID, 3);
  await offerOwnerTodos(db, { model: model().run });
  expect((await decide("approve")).status).toBeLessThan(300);
  expect(listTodos(db).open).toMatchObject([{ title: TODO }]);

  // 旧手机端点「不用」会先问原因，里面有「记成待办」。
  ownerReplied(db, SAID, 2);
  await offerOwnerTodos(db, { model: model("改文案").run });
  expect((await decide("reject", { reason: "todo" })).status).toBeLessThan(300);
  expect(listTodos(db).open.map((todo) => todo.title).sort()).toEqual(["改文案", TODO].sort());
});
