import { describe, expect, test } from "bun:test";
import { getIssue } from "../../db/repositories/issues.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { runInboxProposalAutonomy } from "../../http/pi/piInboxAutonomyExecution.ts";
import { autonomyFixture, SELF, SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { tellPi } from "../tell/tellPi.ts";
import { undoTell } from "../tell/tellUndo.ts";
import { inboxDigest } from "./inboxDigest.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { openChatItems, reopenChatItems } from "./replyClose.ts";
import { parseReviewOutput, reviewSelfReplies } from "./selfReplyReview.ts";
import type { TriageModel } from "./triageRunner.ts";

// 你回过之后关掉已经办完的待办 / 工程活（personal-agent-experience 5.1）。全部为构造数据、假模型。
useProcessTimeZone("Asia/Shanghai");
const setup = autonomyFixture("xuanwu-reply-close-");

async function withItems(f: Awaited<ReturnType<typeof setup>>) {
  const chatId = f.chats["chat-a"]!;
  const bundle = createContextBundle(f.db, {
    source: SOURCE, created_by: "system", reason: "test", trigger: "continuous", event_refs: [f.ids.a1!],
    window: { from: "2026-10-31T09:00:00.000Z", to: "2026-10-31T09:01:00.000Z" }, source_query: {}
  });
  const run = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "inbox.triage.v1", status: "succeeded", input_summary: {} });
  const todo = createAttentionInboxItem(f.db, {
    kind: "todo", source: SOURCE, bundle_id: bundle.id, intake_run_id: run.id, title: "把页面部署到 dev", summary: "部署", primary_intent: "todo",
    suggested_actions: [], confidence: 1, evidence_refs: [`external_event:${f.ids.a1}`], schema_item: { inbox_chat_id: chatId }
  } as never, new Date("2026-10-31T09:01:00.000Z"));
  const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
  await runInboxProposalAutonomy(f.context, proposal.id);
  f.db.sqlite.run("update issues set created_at='2026-10-31T09:02:00.000Z' where source_turn_id=?", [`inbox_chat:${chatId}`]);
  return { chatId, todoId: todo.id };
}

function reply(f: Awaited<ReturnType<typeof setup>>, id: string, at: string, text: string) {
  ingestInboxEvent(f.db, {
    type: "event", id, occurred_at: at, chat: { key: "chat-a", type: "direct", label: "chat-a-label" }, thread_key: "",
    sender: { key: SELF, name: "me" }, is_self: true, text, truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: ""
  }, { source: SOURCE, selfIds: [SELF], now: new Date("2026-10-31T10:00:00.000Z") });
}

describe("你回过之后关掉已经办完的事", () => {
  test("the model picks what your reply settled; only listed refs are accepted; undo reopens; each reply is reviewed once", async () => {
    const f = await setup();
    const { chatId, todoId } = await withItems(f);
    expect(openChatItems(f.db, chatId).map((item) => item.kind)).toEqual(["todo", "issue"]);
    reply(f, "s1", "2026-10-31T09:30:00.000Z", "部署好了");
    const prompts: string[] = [];
    const model: TriageModel = async (request) => {
      prompts.push(request.userPrompt);
      return { output: JSON.stringify({ done: [`todo:${todoId}`, "todo:99999"], why: "你说部署好了" }), model: "fake" };
    };
    const now = new Date("2026-10-31T09:32:00.000Z");
    expect(await reviewSelfReplies(f.db, model, now)).toBe(1);
    expect(prompts[0]).toContain("部署好了");
    expect(openChatItems(f.db, chatId).map((item) => item.kind)).toEqual(["issue"]);
    expect(await reviewSelfReplies(f.db, model, now)).toBe(0);
    expect(prompts).toHaveLength(1);
    const digest = inboxDigest(f.db, now);
    expect(digest.handled.closed_by_reply).toBe(1);
    expect(digest.closed[0]).toMatchObject({ by: "reply", why: "你说部署好了", items: [{ ref: `todo:${todoId}` }] });
    expect(reopenChatItems(f.db, digest.closed[0]!.undo_id, "owner")).toEqual({ reopened: 1 });
    expect(openChatItems(f.db, chatId)).toHaveLength(2);
    expect(() => reopenChatItems(f.db, digest.closed[0]!.undo_id, "owner")).toThrow("已经撤销过了");
  });

  test("a reply still being typed (under a minute) waits; plain acknowledgements close nothing", async () => {
    const f = await setup();
    await withItems(f);
    reply(f, "s1", "2026-10-31T09:30:00.000Z", "好的我晚点弄");
    let calls = 0;
    const model: TriageModel = async () => { calls++; return { output: '{"done":[],"why":""}', model: "fake" }; };
    expect(await reviewSelfReplies(f.db, model, new Date("2026-10-31T09:30:30.000Z"))).toBe(0);
    expect(calls).toBe(0);
    expect(await reviewSelfReplies(f.db, model, new Date("2026-10-31T09:31:30.000Z"))).toBe(0);
    expect(calls).toBe(1);
    expect(() => parseReviewOutput("不是 JSON", [])).toThrow("不是 JSON");
    expect(parseReviewOutput('{"done":["todo:1"]}', []).done).toEqual([]);
  }, 10_000);

  test("tell Pi: this one is done closes the open engineering issue; undo reopens it", async () => {
    const f = await setup();
    const { chatId } = await withItems(f);
    const issue = openChatItems(f.db, chatId).find((item) => item.kind === "issue")!;
    const model: TriageModel = async () => ({ output: JSON.stringify({ reply: "好", action: "mark_done", text: "", project_id: "", tier: "", refs: [issue.ref] }), model: "fake" });
    const result = await tellPi(f.db, { text: "导出那个已经修好了", chatId, actor: "owner", model });
    expect(result).toMatchObject({ action: "mark_done", receipt: `关掉了：${issue.title}` });
    expect(getIssue(f.db, issue.id)?.status).toBe("cancelled");
    undoTell(f.db, result.undo_id, "owner");
    expect(getIssue(f.db, issue.id)?.status).toBe("triage");
  });

  test("clock skew: plugin occurred_at ahead of local clock still finds self reply and closes issue", async () => {
    const f = await setup();
    const { chatId } = await withItems(f);
    const issue = openChatItems(f.db, chatId).find((item) => item.kind === "issue")!;
    // 模拟钉钉时钟比本机快 54 秒：occurred_at=09:30:54Z，本机入库 now=09:30:00Z → last_self_at 被 clamp 成 09:30:00Z
    ingestInboxEvent(f.db, {
      type: "event", id: "skew-other", occurred_at: "2026-10-31T09:30:30.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: "peer-1", name: "琳" }, is_self: false, text: "左滑那个要改吗", truncated: false,
      reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF], now: new Date("2026-10-31T09:29:36.000Z") });
    ingestInboxEvent(f.db, {
      type: "event", id: "skew-self", occurred_at: "2026-10-31T09:30:54.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: SELF, name: "me" }, is_self: true, text: "这不是 bug，不用改了", truncated: false,
      reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF], now: new Date("2026-10-31T09:30:00.000Z") });
    const prompts: string[] = [];
    const model: TriageModel = async (request) => {
      prompts.push(request.userPrompt);
      return { output: JSON.stringify({ done: [issue.ref], why: "你说不是 bug 不用改了" }), model: "fake" };
    };
    expect(await reviewSelfReplies(f.db, model, new Date("2026-10-31T09:31:30.000Z"))).toBe(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("[琳] 左滑那个要改吗");
    expect(prompts[0]).toContain("[本人] 这不是 bug，不用改了");
    expect(getIssue(f.db, issue.id)?.status).toBe("cancelled");
  });

  test("inflight triage window: self reply sent while triage run is executing still reviews newly created issue after triage finishes", async () => {
    const f = await setup();
    const { chatId } = await withItems(f);
    const issue = openChatItems(f.db, chatId).find((item) => item.kind === "issue")!;
    // 把 issue 关联到一次截断到 f.ids.a2 的 triage run，并把 issue.created_at 设为分拣完成时间（晚于下方本人回复）
    f.db.sqlite.run("update issues set description=?, created_at=? where id=?", [
      `核查行为\n\n## 来源\n- external_event:${f.ids.a2}`, "2026-10-31T09:31:00.000Z", issue.id
    ]);
    f.db.sqlite.run(
      "insert into inbox_triage_runs (inbox_chat_id, first_event_id, last_event_id, trigger, prompt_version, status) values (?, ?, ?, 'max_wait', 'v1', 'applied')",
      [chatId, f.ids.a1!, f.ids.a2!]
    );
    // 分拣进行中（state=triaging）用户发了后续回复，时间早于 issue.created_at（09:31:00Z）
    ingestInboxEvent(f.db, {
      type: "event", id: "inflight-self", occurred_at: "2026-10-31T09:30:20.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: SELF, name: "me" }, is_self: true, text: "看错了，这个不是 bug 不用做了", truncated: false,
      reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF], now: new Date("2026-10-31T09:30:20.000Z") });
    f.db.sqlite.run("update inbox_chats set state='triaging' where id=?", [chatId]);
    const prompts: string[] = [];
    const model: TriageModel = async (request) => {
      prompts.push(request.userPrompt);
      return { output: JSON.stringify({ done: [issue.ref], why: "你说不是 bug 不用做了" }), model: "fake" };
    };
    // 分拣中不提前推进游标
    expect(await reviewSelfReplies(f.db, model, new Date("2026-10-31T09:31:30.000Z"))).toBe(0);
    expect(prompts).toHaveLength(0);
    // 分拣落库回到 idle 后，仍能复核分拣期间发出的本人回复并取消该 issue
    f.db.sqlite.run("update inbox_chats set state='idle' where id=?", [chatId]);
    expect(await reviewSelfReplies(f.db, model, new Date("2026-10-31T09:31:30.000Z"))).toBe(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("看错了，这个不是 bug 不用做了");
    expect(getIssue(f.db, issue.id)?.status).toBe("cancelled");
  });
});
