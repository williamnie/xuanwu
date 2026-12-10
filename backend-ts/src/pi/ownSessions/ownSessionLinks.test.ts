import { expect, test } from "bun:test";
import { useTestDatabase, insertProject } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage, type TriageModel, type TriageModelRequest } from "../inbox/triageRunner.ts";
import { correctionParts } from "../inbox/triageCorrections.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import { readInboxAttention } from "../../http/work/commandCenterAttentionDetails.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { listTodos } from "../inbox/todos.ts";
import { insertDesktopTurn, finishDesktopTurn } from "../../app/desktopTurnStore.ts";
import { ownSessionLinkCard, respondOwnSessionLink, type OwnSessionLinkDeps } from "./ownSessionLinks.ts";

// 全部为构造数据。
const database = useTestDatabase("own-session-links-");
const NOW = new Date("2026-11-20T10:00:00.000Z");

function seedSession(db: RunnerDatabase, key = "codex:s1") {
  // 桌面标题和玄武的总结故意不同：卡上要给桌面标题，用户才能在 resume 列表里找到。
  db.sqlite.run(`insert into external_agent_sessions(id,agent,session_id,device_id,machine,cwd,branch,title,updated_at,last_turn_at)
    values(?,?,?,?,?,?,?,?,?,?)`, [key, "codex", `${key.slice(6)}-0123456789`, "session-hook:local:test", "mini", "/repo/movo-mobile", "codex/android-payment", "安卓打包签名", NOW.toISOString(), "2026-11-20T09:00:00.000Z"]);
  db.sqlite.run(`insert into own_session_summaries(session_key,agent,cwd,project_id,headline,summary,status,people_json,covered_seq,last_turn_at,generated_by,updated_at)
    values(?,?,?,?,?,?,?,?,?,?,?,?)`, [key, "codex", "/repo/movo-mobile", "demo", "打 Android 1.0.3 签名 AAB",
    "打好了签名 AAB，交给了赵艺博，还没传 Play 内测", "in_progress", JSON.stringify(["赵艺博"]), 3, "2026-11-20T09:00:00.000Z", "model", NOW.toISOString()]);
}

function seedChat(db: RunnerDatabase, text = "安卓包什么时候能传 Play 内测？") {
  const result = ingestInboxEvent(db, {
    type: "event", id: "m1", occurred_at: "2026-11-20T09:30:00.000Z", chat: { key: "chat-zhao", type: "direct", label: "赵艺博" },
    thread_key: "", sender: { key: "u-zhao", name: "赵艺博" }, is_self: false, text, truncated: false,
    reply_target: { chat: "chat-zhao" }, hints: {}, url: null
  }, { source: "dingtalk", selfIds: ["u-self"], now: NOW });
  if (result.status !== "stored") throw new Error(result.status);
  return { chatId: result.inboxChatId, eventId: result.eventId };
}

function model(output: unknown) {
  const calls: TriageModelRequest[] = [];
  const fn: TriageModel = async request => { calls.push(request); return { output, model: "fake" }; };
  return { calls, fn };
}

const issueDecision = (eventId: number, related?: unknown) => ({
  decisions: [{ event_refs: [`e${eventId}`], conclusion: "triage_issue", reason: "赵艺博问安卓包什么时候传内测", risk: "low", confidence: 0.9,
    issue: { title: "把安卓 1.0.3 传到 Play 内测", body: "上传 AAB 到内部测试轨道", project_id: "demo", project_confidence: 0.9 },
    ...(related ? { related_session: related } : {}) }],
  summary: "赵艺博问安卓内测"
});

async function triage(db: RunnerDatabase, chatId: number, output: unknown) {
  const m = model(output);
  const job = buildTriageJob(db, getInboxChat(db, chatId)!, NOW);
  const result = await runInboxTriage(db, job, new AbortController().signal, { model: m.fn, now: () => NOW, rules: { compiled: "", hash: "" } });
  return { calls: m.calls, result };
}

function deps() {
  const sent: { key: string; text: string; id: string }[] = [];
  const approved: string[] = [];
  const value: OwnSessionLinkDeps & { fail?: string } = {
    send: async (key, text, id) => { if (value.fail) throw new Error(value.fail); sent.push({ key, text, id }); },
    approveProposal: async id => { approved.push(id); }
  };
  return { value, sent, approved };
}

function linkId(db: RunnerDatabase, chatId: number): number {
  return listInboxDecisions(db, chatId, 10)[0]!.attention_item_id;
}

async function setup(related: unknown = { ref: "s1", done: false, note: "你凌晨已打好签名 AAB 交给了赵艺博，还没传 Play 内测" }) {
  const db = await database();
  insertProject(db);
  seedSession(db);
  const { chatId, eventId } = seedChat(db);
  const run = await triage(db, chatId, issueDecision(eventId, related));
  return { db, chatId, eventId, ...run };
}

test("triage context lists related own sessions with s refs", async () => {
  const { calls } = await setup();
  expect(calls[0]!.userPrompt).toContain("## 你最近自己在做的");
  expect(calls[0]!.userPrompt).toContain("s1 ·");
  expect(calls[0]!.userPrompt).toContain("打 Android 1.0.3 签名 AAB");
  expect(calls[0]!.systemPrompt).toContain("related_session");
});

test("a related decision asks first instead of creating the issue proposal", async () => {
  const { db, chatId } = await setup();
  expect(listActionProposals(db)).toHaveLength(0);
  const decision = listInboxDecisions(db, chatId, 10)[0]!;
  expect(decision).toMatchObject({ conclusion: "triage_issue", proposal_id: "" });
  const item = getAttentionInboxItem(db, decision.attention_item_id)!;
  expect(item.primary_intent).toBe("own_session_link");
  const web = readInboxPersonalItems(db).find(row => row.inbox?.kind === "own_session_link");
  expect(web?.inbox).toMatchObject({ title: "赵艺博：把安卓 1.0.3 传到 Play 内测", session: "codex · 安卓打包签名 · movo-mobile @ codex/android-payment · s1-01234" });
  expect(String(web?.inbox?.summary)).toContain("要接着在「安卓打包签名」里做吗？");
  // 同一件事在「待我处理」只出这一张卡，不再被当成「阻塞」告警重复列出。
  expect(readInboxAttention(db, new Date()).some(row => row.attention?.source_refs && (row.attention.source_refs as { local_id: string }[]).some(ref => ref.local_id === String(decision.attention_item_id)))).toBe(false);
  const card = ownSessionLinkCard(db, decision.attention_item_id)!;
  expect(card.choices?.map(choice => choice.id)).toEqual(["continue", "new_issue", "done", "later", "ignore", "not_related"]);
  expect(card.default_choice).toBe("continue");
  expect(card.subject_ref.type).toBe("inbox_decision");
  const feed = projectAppFeed(db).page.items.find(entry => entry.type === "card" && entry.card.id === card.id);
  expect(feed).toBeDefined();
});

test("a ref that was not in the context is dropped and the issue is proposed as usual", async () => {
  const { db, chatId } = await setup({ ref: "s9", done: false, note: "x" });
  const decision = listInboxDecisions(db, chatId, 10)[0]!;
  expect(decision.attention_item_id).toBe(0);
  expect(decision.proposal_id).not.toBe("");
});

test("continue sends the original message into the session and creates nothing else", async () => {
  const { db, chatId } = await setup();
  const d = deps();
  const id = linkId(db, chatId);
  const result = await respondOwnSessionLink(db, d.value, id, "continue", "user:test", NOW);
  expect(result).toMatchObject({ choice: "continue", proposal_id: "", fallback_reason: "" });
  expect(d.sent).toHaveLength(1);
  expect(d.sent[0]).toMatchObject({ key: "codex:s1", id: `own-session-link-${id}` });
  expect(d.sent[0]!.text).toContain("> 安卓包什么时候能传 Play 内测？");
  expect(d.sent[0]!.text).toContain("把安卓 1.0.3 传到 Play 内测");
  expect(listActionProposals(db)).toHaveLength(0);
  expect(getAttentionInboxItem(db, id)!.status).toBe("actioned");
  await expect(respondOwnSessionLink(db, d.value, id, "continue", "user:test", NOW)).rejects.toThrow("已经处理过了");
});

test("continue reads target session turns to synthesize a context-aware prompt, and falls back on model failure", async () => {
  const { db, chatId } = await setup();
  insertDesktopTurn(db, "codex:s1", 1, "先 review !276 和 !274", "2026-11-20T08:30:00.000Z");
  finishDesktopTurn(db, "codex:s1", 1, "!276 还有一个 P2 待修复，修完再合并。", "2026-11-20T08:35:00.000Z", "t1");
  const d = deps();
  const requests: TriageModelRequest[] = [];
  d.value.composePromptModel = async request => {
    requests.push(request);
    return { output: "赵艺博刚在钉钉询问安卓包进度；请结合当前会话里刚打好的 1.0.3 签名 AAB，直接检查并继续上传到 Play 内测。", model: "fake-compose" };
  };
  const id = linkId(db, chatId);
  await respondOwnSessionLink(db, d.value, id, "continue", "user:test", NOW);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.userPrompt).toContain("!276 还有一个 P2 待修复");
  expect(requests[0]!.userPrompt).toContain("安卓包什么时候能传 Play 内测？");
  expect(d.sent[0]!.text).toContain("结合当前会话里刚打好的 1.0.3 签名 AAB");

  // 改选别的会话时，读取的是目标新会话的上下文；若模型报错则平滑退回默认模板。
  const second = await setup();
  seedSession(second.db, "codex:s2");
  insertDesktopTurn(second.db, "codex:s2", 1, "另一个会话的专属上下文", "2026-11-20T08:40:00.000Z");
  finishDesktopTurn(second.db, "codex:s2", 1, "这是 s2 的上一轮回复", "2026-11-20T08:45:00.000Z", "t2");
  const d2 = deps();
  const switchedRequests: TriageModelRequest[] = [];
  d2.value.composePromptModel = async request => {
    switchedRequests.push(request);
    throw new Error("timeout");
  };
  await respondOwnSessionLink(second.db, d2.value, linkId(second.db, second.chatId), "continue:codex:s2", "user:test", NOW);
  expect(switchedRequests).toHaveLength(1);
  expect(switchedRequests[0]!.userPrompt).toContain("这是 s2 的上一轮回复");
  expect(d2.sent[0]!.key).toBe("codex:s2");
  expect(d2.sent[0]!.text).toContain("> 安卓包什么时候能传 Play 内测？");
});

test("continue falls back to the original issue when the session cannot be reached", async () => {
  const { db, chatId } = await setup();
  const d = deps();
  d.value.fail = "电脑离线";
  const result = await respondOwnSessionLink(db, d.value, linkId(db, chatId), "continue", "user:test", NOW);
  expect(result.fallback_reason).toBe("电脑离线");
  expect(d.approved).toEqual([result.proposal_id]);
  expect(getActionProposal(db, result.proposal_id)?.actions[0]?.type).toBe("issue.create");
  expect(listInboxDecisions(db, chatId, 10)[0]!.proposal_id).toBe(result.proposal_id);
});

test("new_issue creates and approves the issue; not_related also records a correction", async () => {
  const first = await setup();
  const d = deps();
  const result = await respondOwnSessionLink(first.db, d.value, linkId(first.db, first.chatId), "new_issue", "user:test", NOW);
  expect(d.approved).toEqual([result.proposal_id]);
  expect(d.sent).toHaveLength(0);

  const second = await setup();
  const other = deps();
  await respondOwnSessionLink(second.db, other.value, linkId(second.db, second.chatId), "not_related", "user:test", NOW);
  expect(other.approved).toHaveLength(1);
  const lines = correctionParts(second.db, second.chatId, "Asia/Shanghai").lines.join("\n");
  expect(lines).toContain("关联到用户自己的会话「打 Android 1.0.3 签名 AAB」，用户说不是同一件事");
});

test("later turns the card into a list-only todo: nothing is sent or created, and no card is shown on web or App", async () => {
  const { db, chatId } = await setup();
  const d = deps();
  const id = linkId(db, chatId);
  expect(ownSessionLinkCard(db, id)!.choices?.find(choice => choice.id === "later")?.label).toBe("先不做，记成待办");
  const result = await respondOwnSessionLink(db, d.value, id, "later", "user:test", NOW);
  expect(result).toMatchObject({ choice: "later", proposal_id: "", fallback_reason: "" });
  expect(d.sent).toHaveLength(0);
  expect(listActionProposals(db)).toHaveLength(0);
  expect(getAttentionInboxItem(db, id)!.status).toBe("actioned");
  expect(ownSessionLinkCard(db, id)).toBeNull();
  const todo = listTodos(db, { now: NOW }).open.find(row => row.id === result.todo_id)!;
  expect(todo).toMatchObject({ title: "把安卓 1.0.3 传到 Play 内测", chat: { label: "赵艺博" } });
  expect(todo.summary).toContain("相关会话：「安卓打包签名」");
  // 只在待办列表里：网页待我处理和 App 动态都不出卡。
  const items = readInboxPersonalItems(db);
  expect(items.some(row => row.inbox?.kind === "own_session_link" || row.inbox?.kind === "todo")).toBe(false);
  expect(projectAppFeed(db).page.items.some(entry => entry.type === "card" && entry.card.id === `todo:${result.todo_id}`)).toBe(false);
});

test("done is offered only when triage thinks it is finished, and creates nothing", async () => {
  const { db, chatId } = await setup({ ref: "s1", done: true, note: "你已经把 AAB 交给赵艺博了" });
  const id = linkId(db, chatId);
  expect(ownSessionLinkCard(db, id)!.default_choice).toBe("done");
  const d = deps();
  await respondOwnSessionLink(db, d.value, id, "done", "user:test", NOW);
  expect(listActionProposals(db)).toHaveLength(0);
  expect(getAttentionInboxItem(db, id)!.status).toBe("ignored");
  expect(ownSessionLinkCard(db, id)).toBeNull();
});

test("the user can say done even when triage did not think it was finished; system actors cannot answer", async () => {
  const { db, chatId } = await setup();
  const d = deps();
  const id = linkId(db, chatId);
  await expect(respondOwnSessionLink(db, d.value, id, "continue", "system", NOW)).rejects.toThrow("user required");
  await expect(respondOwnSessionLink(db, d.value, id, "unknown", "user:test", NOW)).rejects.toThrow("请选一个处理方式");
  expect((await respondOwnSessionLink(db, d.value, id, "done", "user:test", NOW)).proposal_id).toBe("");
  expect(db.sqlite.query<{ status: string }, [number]>("select status from attention_inbox_items where id=?").get(id)?.status).toBe("ignored");
});

test("a wrongly linked session can be switched: the message goes to the picked session, no issue, and a correction is kept", async () => {
  const { db, chatId } = await setup();
  seedSession(db, "codex:s2");
  db.sqlite.run("update external_agent_sessions set title=? where id=?", ["首页改版", "codex:s2"]);
  const id = linkId(db, chatId);
  const card = ownSessionLinkCard(db, id)!;
  expect(card.choices?.map(choice => choice.id)).toEqual(["continue", "new_issue", "done", "later", "ignore", "not_related", "continue:codex:s2"]);
  expect(card.choices?.at(-1)?.label).toBe("不是这个，改到「首页改版」里接着做");
  const web = readInboxPersonalItems(db).find(row => row.inbox?.kind === "own_session_link");
  expect((web?.inbox?.choices as { id: string }[]).map(choice => choice.id)).toContain("continue:codex:s2");

  const d = deps();
  await expect(respondOwnSessionLink(db, d.value, id, "continue:codex:s1", "user:test", NOW)).rejects.toThrow("找不到这个会话");
  await expect(respondOwnSessionLink(db, d.value, id, "continue:codex:nope", "user:test", NOW)).rejects.toThrow("找不到这个会话");
  const result = await respondOwnSessionLink(db, d.value, id, "continue:codex:s2", "user:test", NOW);
  expect(result).toMatchObject({ choice: "continue", session_key: "codex:s2", proposal_id: "", fallback_reason: "" });
  expect(d.sent.map(item => item.key)).toEqual(["codex:s2"]);
  expect(d.sent[0]!.text).toContain("> 安卓包什么时候能传 Play 内测？");
  expect(listActionProposals(db)).toHaveLength(0);
  expect(getAttentionInboxItem(db, id)!.status).toBe("actioned");
  const lines = correctionParts(db, chatId, "Asia/Shanghai").lines.join("\n");
  expect(lines).toContain("用户说关联错了，应该是会话「打 Android 1.0.3 签名 AAB」");
});

test("ignore dismisses the card without creating issue/todo and records an ignore triage annotation", async () => {
  const { db, chatId } = await setup();
  const d = deps();
  const id = linkId(db, chatId);
  const result = await respondOwnSessionLink(db, d.value, id, "ignore", "user:test", NOW);
  expect(result).toMatchObject({ choice: "ignore", proposal_id: "", todo_id: 0 });
  expect(d.sent).toHaveLength(0);
  expect(listActionProposals(db)).toHaveLength(0);
  expect(getAttentionInboxItem(db, id)!.status).toBe("ignored");
  const ann = db.sqlite.query<{ expected_conclusion: string; predicted_conclusion: string }, [number]>(
    "select expected_conclusion, predicted_conclusion from inbox_triage_annotations where inbox_chat_id=?"
  ).get(chatId);
  expect(ann).toEqual({ expected_conclusion: "ignore", predicted_conclusion: "triage_issue" });
});
