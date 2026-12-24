import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { flushAppPush } from "../../app/appPush.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { runPiConversationPrompt } from "../../http/pi/piConversationApi.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";
import { useMatterChat } from "../../testing/matterChat.ts";
import { createPiRuntimeToolKit } from "../tools/piRuntimeTools.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage, type TriageModel } from "../inbox/triageRunner.ts";
import { runMatterSessions } from "./matterSession.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { appendMatterEvent, getMatter, matterForEntity, ownerStopped, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { askUser, deliverMatter } from "./matterTools.ts";
import { amendMatter, createOwnerMatterTools } from "./ownerMatterTools.ts";

const open = useMatterChat("matter-stop-");
const fauxPi = useFauxPi("stop-chat");
const words = "这事你不用查了，我让他去找其他的同事了";
const chat = "xuanwu-mobile";
const question = "正式环境新模型公告的构建版本是22号的吗";
const now = new Date();
function receive(db: RunnerDatabase, text: string) {
  const result = ingestInboxEvent(db, {
    type: "event", id: crypto.randomUUID(), occurred_at: now.toISOString(), chat: { key: "a", type: "direct", label: "A" },
    thread_key: "", sender: { key: "a", name: "A" }, is_self: false, text,
    truncated: false, reply_target: { chat: "a" }, hints: {}, url: null
  }, { source: "demo-im", selfIds: ["owner"], now });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}

async function triage(db: RunnerDatabase, event: ReturnType<typeof receive>, purpose: string, ref = "", during?: () => Promise<void>) {
  let prompt = "";
  const model: TriageModel = async request => {
    prompt = request.userPrompt;
    await during?.();
    return { model: "test", inputTokens: 1, outputTokens: 1, output: { summary: purpose, decisions: [
      { event_refs: [`e${event.eventId}`], conclusion: "direct_task", purpose, risk: "low", confidence: 0.92, reason: purpose,
        ...(ref ? { matter: { ref } } : {}) }
    ] } };
  };
  const job = buildTriageJob(db, getInboxChat(db, event.inboxChatId)!, now);
  const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: () => now, rules: { compiled: "", hash: "" } });
  expect(result.status).toBe("applied");
  return prompt;
}

async function setup() {
  const db = await open();
  const event = receive(db, question);
  await triage(db, event, "核对正式环境公告构建版本");
  const id = matterForEntity(db, "external_event", event.eventId)!;
  const tool = createOwnerMatterTools(db, { source: "runner_chat", sourceTurn: { id: "turn", userPrompt: words }, conversationID: chat })
    .find(t => t.name === "matter_stop")!;
  const stop = async (action_id?: string, quote = words) => (await tool.execute("stop", { matter_id: id, quote, action_id } as never,
    undefined, undefined, undefined as never)).details;
  return { db, id, stop };
}

test("direct_task followups join the original, including messages queued before the owner's stop", async () => {
  const { db, id, stop } = await setup();
  const first = receive(db, "Dev 有24号版本");
  await triage(db, first, "比较 Dev 和正式环境", "m1");
  expect(matterForEntity(db, "external_event", first.eventId)).toBe(id);
  expect(readMatterView(db, id)!.intents.map(i => i.raw_quote)).toEqual([question, "Dev 有24号版本"]);
  const queued = receive(db, "正式环境还没有");
  expect(await stop()).toMatchObject({ ok: true, status: "dropped" });
  const prompt = await triage(db, queued, "对比24号版本", "m1");
  expect(prompt).toContain("用户已叫停");
  expect(matterForEntity(db, "external_event", queued.eventId)).toBe(id);
  const quoted = receive(db, "补充一下\n> 引用 A：" + question);
  await triage(db, quoted, "再看一下");
  expect(matterForEntity(db, "external_event", quoted.eventId)).toBe(id);
  const plain = receive(db, "新模型公告的构建版本再补充一张截图");
  await triage(db, plain, "核对截图");
  expect(matterForEntity(db, "external_event", plain.eventId)).toBe(id);
  expect(listInboxDecisions(db, queued.inboxChatId).filter(d => d.conclusion === "ignore")).toHaveLength(3);
  expect(pendingMatterEvents(db)).toEqual([]);
  expect((await runMatterSessions(db)).status).toBe("skipped");
  const other = receive(db, "另一个问题，查下站点地图");
  await triage(db, other, "核对站点地图");
  expect(pendingMatterEvents(db)).toHaveLength(1);
  expect(pendingMatterEvents(db)[0]!.matter_id).not.toBe(id);
});

test("a stop during triage wins over the old decision, only the owner can resume", async () => {
  const { db, id, stop } = await setup();
  await triage(db, receive(db, "补充一张图"), "再查一下", "m1", async () => {
    expect(await stop()).toMatchObject({ ok: true });
  });
  expect(pendingMatterEvents(db)).toEqual([]);
  expect(ownerStopped(db, id)).toBe(true);
  appendMatterEvent(db, { matterId: id, kind: "new_message", needsDecision: true, dedupeKey: "late" });
  expect(pendingMatterEvents(db)).toEqual([]);
  amendMatter(db, { matterId: id, words: "恢复查询", quote: "恢复查询", sourceRef: "chat_turn:resume" });
  expect(ownerStopped(db, id)).toBe(false);
  expect(pendingMatterEvents(db).map(e => e.kind)).toEqual(["owner_amended"]);
});

test("stop rejects only the matter and specified chat approvals, their returns never wake the matter", async () => {
  const { db, id, stop } = await setup();
  const pending = (conversationID: string) => (createPendingPiAction(db, { source: "pi_main", conversationID },
    { actionType: "host.shell_exec", payload: { command: "example" }, rationale: "check" }) as { action_id: string }).action_id;
  const background = pending(matterConversationId(id));
  const extra = pending(chat);
  const unrelated = pending(chat);
  const foreign = pending("another-chat");
  expect(await stop(foreign)).toMatchObject({ ok: false });
  expect(await stop(extra, "编出来的要求")).toMatchObject({ ok: false });
  expect(getPiAction(db, background)?.status).toBe("pending");
  expect(await stop(extra)).toMatchObject({ ok: true });
  // 卡片可能先一步被处理，重复叫停依然成功。
  expect(await stop(background)).toMatchObject({ ok: true, rejected_actions: [] });
  expect([background, extra, unrelated, foreign].map(a => getPiAction(db, a)?.status)).toEqual(["rejected", "rejected", "pending", "pending"]);
  expect((await runMatterSessions(db)).status).toBe("skipped");
  expect(getMatter(db, id)?.status).toBe("dropped");
});

test("stopping an active turn aborts it and prevents a late question, notification, nudge or fallback", async () => {
  const { db, id, stop } = await setup();
  let calls = 0;
  let aborted = false;
  const result = await runMatterSessions(db, { decide: async (_db, _prompt, turn) => {
    calls++;
    await stop();
    aborted = !!turn.signal?.aborted;
    throw new Error("aborted");
  } });
  expect(aborted).toBe(true);
  expect(result).toMatchObject({ status: "ran", fallback: 0, waiting: 0 });
  expect(calls).toBe(1);
  expect(() => askUser(db, { matterId: id, question: "截图？", actor: "pi_main", now })).toThrow("owner stopped");
  expect(deliverMatter(db, { matterId: id, mode: "push", ownerAction: "截图", text: "发一下", actor: "pi_main", now }).mode).toBe("silent");
  expect(db.sqlite.query("select id from pi_action_proposals").all()).toEqual([]);
  expect(db.sqlite.query("select id from app_messages").all()).toEqual([]);
});

test("mobile chat can stop from a notice, even before push reconciliation; stale session tools cannot run", async () => {
  const { db, id } = await setup();
  ensureDefaultPiAgent(db);
  const faux = fauxPi(db);
  const kit = createPiRuntimeToolKit(db, undefined, { conversationID: matterConversationId(id), source: "pi_main" });
  const shell = kit.customTools.find(tool => tool.name === "host_shell")!;
  const asked = askUser(db, { matterId: id, question: "请提供截图", actor: "pi_main", now: new Date() });
  expect(asked.delivery).toBe("app_delivered");
  let seen = "";
  faux.setResponses([
    // 回话前那次小核对没认出是叫停：大脑自己用工具停，一样算数。
    fauxAssistantMessage(JSON.stringify({ quote: "", scope: "", work: "" })),
    context => {
      seen = JSON.stringify(context.messages);
      return fauxAssistantMessage([fauxToolCall("matter_stop", { matter_id: id, quote: words })], { stopReason: "toolUse" });
    },
    () => fauxAssistantMessage("已停止")
  ]);
  await runPiConversationPrompt({ database: db }, { conversationId: chat, title: "手机上的玄武", prompt: words });
  expect(seen).toContain(`[matter_id=${id}]`);
  expect(ownerStopped(db, id)).toBe(true);
  await expect(shell.execute("late", { command: "pwd", reason: "迟到的查询" } as never, undefined, undefined, undefined as never)).rejects.toThrow("owner stopped");
  let sent = 0;
  await flushAppPush(db, { send: async () => { sent++; return "OK"; } });
  expect(sent).toBe(0);
  expect(db.sqlite.query("select 1 from app_push_cards where pending=1").get()).toBeNull();
});
