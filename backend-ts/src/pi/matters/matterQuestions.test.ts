import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import type { RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { brainSharedContext } from "../brain/brainTurn.ts";
import { ownerIdentityLine, ownerNames } from "../brain/ownerIdentity.ts";
import { findRefs, refHome, restoreExactRefs, restoreExactRefsDeep } from "../inbox/exactRefs.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { resolveToolSession } from "../runnerTools/runnerActionValues.ts";
import { noteMatterLookup, openLookups, type FinishedTool } from "./matterLookups.ts";
import { recordMatterOwnerReply } from "./matterOwnerProgress.ts";
import { matterPrompt } from "./matterPrompt.ts";
import { parseDeliveryCheck, parseOwnerPromise } from "./matterQuestionPrompts.ts";
import { runMatterSessions, type MatterDecide } from "./matterSession.ts";
import { addMatterIntent, appendMatterEvent, createMatter, linkEntity, readMatterView, setMatterStatus } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";

// 全部为构造数据。
const open = useTestDatabase("matter-questions-");
const fauxPi = useFauxPi("matter-questions");
const UUID = "c0528000-f636-435e-959c-57cc69600000";
const OTHER = "ccdf0000-1111-4222-8333-444455556666";
const REAL = `sess_${UUID}`;
const WRONG = `session_${UUID}`;

let eventNo = 100;
function said(db: RunnerDatabase, content: string, extra: { self?: boolean; actor?: string; origin?: string } = {}): number {
  const id = eventNo++;
  db.sqlite.run("insert into external_events (id,source,external_id,dedupe_key,event_type,content,sender_key,is_self,actor,origin) values (?,'demo',?,?,'message',?,?,?,?,?)",
    [id, `e${id}`, `e${id}`, content, extra.self ? "me" : "alice", extra.self ? 1 : 0, extra.actor ?? "", extra.origin ?? ""]);
  return id;
}
function handedOver(db: RunnerDatabase, words: string, title = "看一段会话"): number {
  const matter = createMatter(db, { title, originKind: "owner_chat", status: "in_progress" });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: words, sourceText: words });
  appendMatterEvent(db, { matterId: matter.id, kind: "take_on", dedupeKey: `take_on:${matter.id}`, needsDecision: true, payload: { title, instruction: words } });
  return matter.id;
}
const call = async (db: RunnerDatabase, name: string, input: unknown, checkModel?: TriageModel) =>
  (await createMatterTools(db, { source: "pi_main", checkModel }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never)).details as Record<string, unknown>;
const lookup = (ref: string, patch: Partial<FinishedTool> = {}): FinishedTool =>
  ({ name: "session_read_summary", args: { session_key: ref }, details: undefined, text: "Session not found", isError: true, ...patch });
const messages = (db: RunnerDatabase, matterId: number) => readMatterView(db, matterId)!.events
  .filter((event) => ["delivered", "asked_user"].includes(event.kind)).map((event) => ({ kind: event.kind, text: String(event.payload.text ?? event.payload.question) }));

test("an id the model rewrote goes back to the spelling used in the chat, and only then", async () => {
  const db = await open();
  said(db, `帮忙看下 ${REAL}`);
  said(db, `代发的回复里写错了 ${WRONG}`, { origin: "xuanwu_sent" });
  expect(restoreExactRefs(db, `排查会话 ${WRONG} 的问题`)).toBe(`排查会话 ${REAL} 的问题`);
  expect(restoreExactRefs(db, REAL)).toBe(REAL);
  // 聊天里没见过的、玄武自己的会话编号，都不动。
  expect(restoreExactRefs(db, `session_${OTHER} codex:${UUID}`)).toBe(`session_${OTHER} codex:${UUID}`);
  expect(restoreExactRefsDeep(db, { memories: [{ content: WRONG }], refs: ["m1"], score: 3 })).toEqual({ memories: [{ content: REAL }], refs: ["m1"], score: 3 });
  // 两种写法都出现过时分不清，保持原样。
  said(db, `也有人写 sid_${UUID}`);
  expect(restoreExactRefs(db, WRONG)).toBe(WRONG);
  expect(createMatter(db, { title: "x", originKind: "owner_chat" }).title).toBe("x");
});

test("where an id lives is learned from links people shared", async () => {
  const db = await open();
  expect(refHome(db, REAL)).toBe("");
  said(db, `看这个 https://admin.example.test/user-sessions?tab=1&session_id=sess_${OTHER}，有报错`);
  expect(refHome(db, REAL)).toBe("admin.example.test");
  expect(refHome(db, "https://git.example.test/a/b")).toBe("git.example.test");
  expect(findRefs(`https://admin.example.test/s?id=sess_${OTHER}，还有 ${REAL}。`)).toEqual([`https://admin.example.test/s?id=sess_${OTHER}`, REAL]);
  expect(() => resolveToolSession(db, REAL, "runner_chat")).toThrow("admin.example.test");
  expect(() => resolveToolSession(db, "nope", "runner_chat")).not.toThrow("admin.example.test");
});

test("the owner's own name comes from the messages they sent and reaches every background turn", async () => {
  const db = await open();
  expect(ownerIdentityLine(db)).toBe("");
  said(db, "你好", { self: true, actor: "Li Lei 李雷" });
  said(db, "在吗", { actor: "Han Meimei" });
  expect(ownerNames(db)).toEqual(["Li Lei 李雷"]);
  expect(ownerIdentityLine(db)).toContain('"李雷"');
  expect(brainSharedContext(db)).toContain('"Li Lei 李雷"');
  expect(ownerIdentityLine(db)).not.toContain("Han Meimei");
});

test("a real turn that could not open what it was given, and says nothing about it, still asks the owner once", async () => {
  const db = await open();
  ensureDefaultPiAgent(db);
  said(db, `https://admin.example.test/s?session_id=sess_${OTHER}`);
  said(db, `看下 ${REAL}`);
  const id = handedOver(db, `看下 ${REAL} 为什么失败`);
  const faux = fauxPi(db);
  let toolError = "";
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("session_read_summary", { session_key: WRONG })], { stopReason: "toolUse" }),
    (context: unknown) => {
      toolError = JSON.stringify((context as { messages: unknown[] }).messages.at(-1));
      return fauxAssistantMessage([fauxToolCall("matter_set_status", { matter_id: id, status: "waiting_others", reason: "等结果" })], { stopReason: "toolUse" });
    },
    fauxAssistantMessage("先这样")
  ]);
  expect(await runMatterSessions(db)).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
  expect(toolError).toContain("admin.example.test");
  const [asked, ...more] = messages(db, id);
  expect(more).toEqual([]);
  expect(asked!.kind).toBe("asked_user");
  expect(asked!.text).toContain(REAL);
  expect(asked!.text).toContain("admin.example.test");
  expect(readMatterView(db, id)!.status).toBe("waiting_user");
  // 同一样东西再打不开也不重复问。
  noteMatterLookup(db, id, lookup(WRONG));
  expect(openLookups(db, id)).toEqual([]);
});

test("a message that leaves out the failed lookup gets the question added; one that already asks is left alone", async () => {
  const db = await open();
  const silent = handedOver(db, `看下 ${REAL}`);
  noteMatterLookup(db, silent, lookup(REAL));
  const sent = await call(db, "matter_deliver", { matter_id: silent, mode: "push", text: "资料还不够，先记下。" });
  expect(String(sent.question_added)).toContain(REAL);
  expect(messages(db, silent)[0]!.text).toStartWith("资料还不够，先记下。\n");
  await call(db, "matter_deliver", { matter_id: silent, mode: "push", text: "还是那样。" });
  expect(messages(db, silent)[1]!.text).toBe("还是那样。");

  const asking = handedOver(db, `看下 ${REAL}`);
  noteMatterLookup(db, asking, lookup(REAL));
  await call(db, "matter_ask_user", { matter_id: asking, question: `${REAL} 我打不开，能导出发我吗？` });
  expect(messages(db, asking)).toEqual([{ kind: "asked_user", text: `${REAL} 我打不开，能导出发我吗？` }]);
  expect(openLookups(db, asking)).toEqual([]);
});

test("only what a person handed over counts, and opening it later clears it", async () => {
  const db = await open();
  const url = "https://docs.example.test/spec/1";
  const id = handedOver(db, `按 ${url} 和 ${REAL} 做`);
  noteMatterLookup(db, id, lookup(`sess_${OTHER}`));
  noteMatterLookup(db, id, lookup(REAL, { name: "issue_enqueue" }));
  noteMatterLookup(db, id, lookup(REAL, { details: { status: "denied" }, isError: false }));
  noteMatterLookup(db, id, lookup(REAL, { name: "host_shell", args: { command: `open ${REAL}` }, details: { mode: "approval" }, isError: false }));
  expect(openLookups(db, id)).toEqual([]);
  noteMatterLookup(db, id, lookup(REAL, { name: "host_shell", args: { command: `grep ${REAL} app.log` }, details: { mode: "read_only", exit_code: 1, stderr: "" }, isError: false }));
  noteMatterLookup(db, id, lookup(url, { name: "capability_invoke", args: { tool_id: "mcp:web_fetch", arguments: { url } }, text: "capability web_fetch did not complete: 401 Unauthorized" }));
  expect(openLookups(db, id)).toEqual([{ ref: REAL, reason: "" }, { ref: url, reason: "401 Unauthorized" }]);
  // 搜索跑成功不算打开。
  noteMatterLookup(db, id, lookup(REAL, { name: "session_list", isError: false, details: { items: [] } }));
  noteMatterLookup(db, id, lookup(url, { name: "web_fetch", args: { url }, isError: false, details: { text: "ok" } }));
  expect(openLookups(db, id).map((item) => item.ref)).toEqual([REAL]);
});

test("no question when the matter is closed or the work was handed on in the same turn", async () => {
  const db = await open();
  for (const finish of ["closed", "handed on"]) {
    const id = handedOver(db, `看下 ${REAL}`);
    const decide: MatterDecide = async () => {
      noteMatterLookup(db, id, lookup(REAL));
      if (finish === "closed") setMatterStatus(db, id, "dropped");
      appendMatterEvent(db, { matterId: id, kind: finish === "closed" ? "status_set" : "redispatched", dedupeKey: `${finish}:${id}` });
    };
    await runMatterSessions(db, { decide });
    expect(messages(db, id)).toEqual([]);
  }
});

test("a finished push goes through the small check: its question is added, failures and quiet modes send the text as written", async () => {
  const db = await open();
  const id = handedOver(db, "查一下样式改到哪了");
  const inputs: string[] = [];
  const model = (output: unknown): TriageModel => async (request) => { inputs.push(request.userPrompt); return { output }; };
  const deliver = (mode: string, text: string, checkModel: TriageModel) => call(db, "matter_deliver", { matter_id: id, mode, text }, checkModel);
  appendMatterEvent(db, { matterId: id, kind: "new_message", dedupeKey: "m1", payload: { text: "明天发布" } });

  await deliver("push", "没有链接，没法检查。", model('{"kind":"blocked","asked":"查一下样式改到哪了","left":"没有链接","question":"能把链接发我吗？"}'));
  await deliver("push", "已经发布。", model('{"kind":"none","question":"要不要再看看？"}'));
  await deliver("push", "已经发布。", async () => { throw new Error("model down"); });
  expect(messages(db, id).map((item) => item.text)).toEqual(["没有链接，没法检查。\n能把链接发我吗？", "已经发布。", "已经发布。"]);
  expect(inputs[0]).toContain("new_message: 明天发布");
  // 已经在问、只进简报、不说的，都不花这次调用。
  await deliver("push", "要不要现在发布？", model("{}"));
  await deliver("brief", "进简报", model("{}"));
  await deliver("silent", "", model("{}"));
  expect(inputs).toHaveLength(2);
});

test("a question found by the check lets a push through that would otherwise only reach the brief", async () => {
  const db = await open();
  const id = createMatter(db, { title: "同事问的事", originKind: "inbox_proposal" }).id;
  const none: TriageModel = async () => ({ output: { kind: "none", question: "" } });
  const blocked: TriageModel = async () => ({ output: { kind: "blocked", asked: "", left: "没找到分支", question: "能给我分支名吗？" } });
  expect(await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "没找到分支。" }, none)).toMatchObject({ mode: "brief", downgraded_from: "push" });
  expect(await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "没找到分支。" }, blocked)).toMatchObject({ mode: "push", question_added: "能给我分支名吗？" });
  // 模型自己已经问清楚了的也一样。
  addMatterIntent(db, { matterId: id, kind: "original", requester: "alice", rawQuote: `看下 ${REAL}`, sourceText: `看下 ${REAL}` });
  noteMatterLookup(db, id, lookup(REAL));
  const asked = await call(db, "matter_deliver", { matter_id: id, mode: "push", text: `${REAL} 打不开，能导出发我吗？` }, none);
  expect(asked).toMatchObject({ mode: "push" });
  expect(asked.question_added).toBeUndefined();
});

test("replies the owner sent are stated as sent in every later turn", async () => {
  const db = await open();
  const id = handedOver(db, "回一下进度");
  linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: "draft-1", role: "draft" });
  recordMatterOwnerReply(db, "draft-1", "今天定下来", "2026-12-21T03:05:59.000Z");
  const view = readMatterView(db, id)!;
  const prompt = matterPrompt(db, view, [], true);
  expect(prompt).toContain("really sent");
  expect(prompt).toContain("今天定下来");
  expect(view.events.at(-1)!.payload).toMatchObject({ text: "今天定下来", sent: true });
});

test("the parsers only accept what the prompts allow", () => {
  const said = "好的，我一会 先切分支";
  const promise = { quote: "我一会先切分支", doer: "me", state: "pending", todo: "切分支" };
  expect(parseOwnerPromise(JSON.stringify(promise), said)).toBe("切分支");
  for (const wrong of [{ doer: "other" }, { state: "done" }, { quote: "我明天发版" }, { quote: "好" }, { todo: "没有" }, { todo: "" }]) {
    expect(parseOwnerPromise({ ...promise, ...wrong }, said)).toBe("");
  }
  expect(parseOwnerPromise("not json", said)).toBe("");
  const report = { message: "没找到分支。", facts: [], requests: [], latestResult: null };
  expect(parseDeliveryCheck('```json\n{"kind":"blocked","left":"没找到分支","question":"能给我\\n分支名吗？"}\n```', report)).toBe("能给我 分支名吗？");
  expect(parseDeliveryCheck({ kind: "promise", left: "没找到分支", question: "记吗？" }, report)).toBe("");
});
