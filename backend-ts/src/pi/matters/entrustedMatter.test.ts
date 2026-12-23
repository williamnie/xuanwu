import { expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiDispatchPlanTools } from "../brain/dispatchPlanTool.ts";
import { DISPATCH_PROPOSED_EVENT, entrustMatter, needsOwnerGoAhead } from "./entrustedMatter.ts";
import { runMatterSessions } from "./matterSession.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { addMatterIntent, createMatter, readMatterView } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";

const open = useTestDatabase("entrusted-matter-");
const now = new Date("2026-12-09T01:00:00Z");
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);

function entrusted(db: RunnerDatabase, content = "查一下 51 的状态"): number {
  db.sqlite.run("insert into inbox_chats(id,source,chat_key,label) values(7,'demo','chat','Alice')");
  db.sqlite.run(`insert into external_events (id,source,external_id,dedupe_key,event_type,content,inbox_chat_id,sender_key,is_self,occurred_at)
    values(19,'demo','e19','e19','message',?,7,'alice',0,?)`, [content, now.toISOString()]);
  return entrustMatter(db, { title: "查任务 51", source: "demo", chatId: 7, projectId: "", eventIds: [19], now });
}
const proposals = (db: RunnerDatabase) => db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals order by created_at, id").all().map((row) => getActionProposal(db, row.id)!);

test("a colleague's question is answered in the matter's own session: the owner is told, the reply stays a draft", async () => {
  const db = await open();
  const id = entrusted(db);
  let prompt = "";
  const result = await runMatterSessions(db, { decide: async (_db, input) => {
    prompt = input;
    await call(db, "matter_deliver", { matter_id: id, mode: "brief", text: "51 已经完成。" });
    await call(db, "draft_reply", { matter_id: id, text: "51 已经完成了。" });
  } });
  // 不等合并窗口：同事在等。
  expect(result).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
  expect(prompt).toContain("查一下 51 的状态");
  const [draft] = proposals(db);
  expect(draft).toMatchObject({ status: "proposed", source_item_ids: ["inbox_chat:7"], evidence_refs: ["external_event:19"],
    actions: [{ type: "message.reply_draft", requires_approval: true, payload: { action_mode: "draft_only", draft: "51 已经完成了。" } }] });
  expect(readMatterView(db, id)!.links).toContainEqual(expect.objectContaining({ entity_type: "pi_action_proposal", role: "draft" }));
  // 回答别人的草稿不能被当成事实告知自动代发。
  const sent = await call(db, "draft_send_fact", { draft_id: draft!.id, fact_type: "status", evidence_refs: ["external_event:19"] }).then((r) => JSON.stringify(r), String);
  expect(sent).not.toContain('"sent":true');
  expect(getActionProposal(db, draft!.id)!.status).toBe("proposed");
});

test("work asked for by a colleague becomes a task card instead of starting, until the owner has spoken", async () => {
  const db = await open();
  const id = entrusted(db, "帮忙把 51 修一下");
  expect(needsOwnerGoAhead(db, id)).toBe(true);
  const dispatch = createPiDispatchPlanTools(db, { source: "pi_main", conversationID: matterConversationId(id) }).find((tool) => tool.name === "dispatch_start")!;
  const input = { title: "修 51", instruction: "修好 51 并验证", done_when: ["51 能打开"] };
  const run = async () => JSON.stringify(await dispatch.execute("d", input as never, undefined, undefined, undefined as never));
  expect(await run()).toContain("waiting_for_owner");
  expect(await run()).toContain("waiting_for_owner");
  expect(db.sqlite.query("select id from issues").all()).toEqual([]);
  expect(proposals(db)).toHaveLength(1);
  expect(proposals(db)[0]).toMatchObject({ status: "proposed", actions: [{ type: "issue.create", requires_approval: true }] });
  expect(readMatterView(db, id)!.status).toBe("waiting_user");
  await expect(call(db, "matter_redispatch", { matter_id: id, instruction: "直接修" })).rejects.toThrow("dispatch_start");
  addMatterIntent(db, { matterId: id, kind: "owner_amendment", requester: "owner", rawQuote: "你去修吧", sourceText: "你去修吧", now });
  expect(needsOwnerGoAhead(db, id)).toBe(false);
});

test("when the session cannot look it up, the owner gets one task card and nothing starts", async () => {
  const db = await open();
  const id = entrusted(db);
  expect(await runMatterSessions(db, { decide: async () => { throw new Error("model down"); } })).toMatchObject({ status: "failed", fallback: 1 });
  expect((await runMatterSessions(db, { immediate: true, decide: async () => undefined })).reason).toBe("idle");
  expect(proposals(db)).toHaveLength(1);
  expect(readMatterView(db, id)!.events.map((event) => event.kind)).toContain(DISPATCH_PROPOSED_EVENT);
  expect(db.sqlite.query("select id from issues").all()).toEqual([]);
});

test("draft_reply refuses matters that did not start from a colleague's message", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "查任务", originKind: "owner_chat", status: "in_progress", now });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: "查任务", sourceText: "查任务", sourceRef: "conversation:owner", now });
  await expect(call(db, "draft_reply", { matter_id: matter.id, text: "好了" })).rejects.toThrow("no colleague's message");
  expect(proposals(db)).toEqual([]);
});

test("the real replay scorer treats direct_task as action on negative examples", async () => {
  const { scoreTriageOutput } = await import("../evals/triageEvalScore.ts");
  const result = scoreTriageOutput({ id: "negative", run_id: 1, event_ids: [20], kinds: ["none"], why: "notification" }, {
    summary: "", decisions: [{ event_refs: ["e20"], conclusion: "direct_task", reason: "check", purpose: "核对日志", confidence: 0.9, risk: "low" }]
  });
  expect(result).toMatchObject({ ok: false, kind: "act", false_act: true });
});
