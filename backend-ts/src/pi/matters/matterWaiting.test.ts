import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import type { SourceEventLine } from "../inbox/sourceEvent.ts";
import { runInboxTriage, type TriageModel } from "../inbox/triageRunner.ts";
import { attachTriageMessages, matterCandidates } from "./matterTriage.ts";
import { addMatterIntent, createMatter, draftStaleness, linkEntity, matterForEntity, readMatterView } from "./matterStore.ts";
import { matchWaitingMatter } from "./matterWaiting.ts";

const open = useTestDatabase("matter-waiting-");

test("a cross-chat reply from the specific colleague wakes the correct waiting matter once", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "复查安卓支付日志", originKind: "owner_chat", status: "waiting_others" });
  db.sqlite.run("update matters set waiting_person_key = 'dingtalk:alice', waiting_topic = '复查安卓支付日志' where id = ?", [matter.id]);
  const now = new Date("2026-12-09T00:00:00Z");
  expect(matterCandidates(db, 42, (text) => text, { senderKeys: ["alice"], source: "dingtalk", now }).refs)
    .toEqual([{ ref: "m1", matter_id: matter.id }]);
  expect(matchWaitingMatter(db, "dingtalk", "bob", "安卓支付日志已查完")).toBeNull();
  expect(matchWaitingMatter(db, "dingtalk", "alice", "看到了")).toBeNull();
  expect(matchWaitingMatter(db, "dingtalk", "alice", "安卓支付日志已查完")).toBe(matter.id);
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, occurred_at)
    values (7, 'dingtalk', 'x7', 'x7', 'message', '安卓支付日志已查完', 42, 'alice', 0, ?)`, [now.toISOString()]);
  for (let replay = 0; replay < 2; replay++) attachTriageMessages(db, {
    matterId: matter.id, conclusion: "ignore", eventIds: [7],
    segment: [{ event_id: 7, sender_name: "Alice", text: "安卓支付日志已查完" }], now
  });
  const result = readMatterView(db, matter.id)!;
  expect(result.status).toBe("in_progress");
  expect(result.events.filter((event) => event.needs_decision).map((event) => event.kind)).toEqual(["waited_reply"]);
  expect(result.links).toContainEqual(expect.objectContaining({ entity_type: "external_event", entity_id: "7" }));
});

test("when triage already creates an issue (triage_issue), waking a waiting matter does not queue a pending waited_reply decision", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "等待新版设计稿", originKind: "commitment", status: "waiting_others" });
  db.sqlite.run("update matters set waiting_person_key = 'dingtalk:alice', waiting_topic = '新版设计稿' where id = ?", [matter.id]);
  const now = new Date("2026-12-21T06:13:34Z");
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, occurred_at)
    values (8687, 'dingtalk', 'x8687', 'x8687', 'message', '[文件] design-v2.zip', 231, 'alice', 0, ?)`, [now.toISOString()]);
  attachTriageMessages(db, {
    matterId: matter.id, conclusion: "triage_issue", eventIds: [8687],
    segment: [{ event_id: 8687, sender_name: "Alice", text: "[文件] design-v2.zip" }], now
  });
  const result = readMatterView(db, matter.id)!;
  expect(result.status).toBe("in_progress");
  expect(result.events.map((event) => event.kind)).toContain("waited_reply");
  expect(result.events.filter((event) => event.needs_decision)).toEqual([]);
});

// 下面都是构造数据。同一个人聊两件不相干的事：只有常用词重合时不能并到一起。
const COUPON = "继续用与测试账户绑定的美区 Apple ID 验证优惠券折扣，目前正式版中央弹窗已显示，但账号未绑定，优惠价格尚未确认";
const RELEASE_QUESTION = "安卓和 IOS 发布流程一样吗？我先回归，发布后继续从 Google Play 下载正式版再跑一遍流程。";
const DAY = 86_400_000;
const START = Date.parse("2026-12-09T01:00:00Z");

function waitFor(db: RunnerDatabase, topic: string, now = new Date(START)): number {
  const { id } = createMatter(db, { title: topic.slice(0, 60), originKind: "commitment", status: "waiting_others", now });
  db.sqlite.run("update matters set waiting_person_key = 'dingtalk:alice', waiting_topic = ? where id = ?", [topic, id]);
  return id;
}

describe("matching a colleague's message to what we are waiting for", () => {
  test.each([
    ["the coupon check and a release question", COUPON, RELEASE_QUESTION],
    ["two pieces of work deployed to the same environment", "等支付服务部署到测试环境后验证回调签名", "登录页已经部署到测试环境，帮忙看下按钮颜色"],
    ["the same deadline", "今天下班前给出新版设计稿", "今天下班前能把报销单给我吗"],
    ["links to the same site", "确认 https://git.example.com/acme/shop/issues/12 的退款说明", "看下 https://git.example.com/acme/shop/pull/88 的首页动画"],
    ["English small words", "Confirm that the refund notice is ready for the release", "Is the login page ready for the release? I will check that the button works"],
    ["a plain acknowledgment", COUPON, "好的，收到，我确认一下"]
  ])("unrelated: %s", async (_name, topic, text) => {
    const db = await open();
    waitFor(db, topic);
    expect(matchWaitingMatter(db, "dingtalk", "alice", text)).toBeNull();
  });

  test.each([
    ["a specific phrase", "复查安卓支付日志", "安卓支付日志已查完"],
    ["two phrases inside a long topic", COUPON, "优惠券折扣好了，中央弹窗里能看到价格"],
    ["a ticket number", "等后端确认 PAY-1024 的处理结果", "pay-1024 修好了"],
    ["a session id", "打开 sess_c052af 看看报错", "sess_c052af 可以打开了"],
    ["an English phrase", "Recheck the Android payment logs", "Android payment logs are clean now"]
  ])("the same thing: %s", async (_name, topic, text) => {
    const db = await open();
    const id = waitFor(db, topic);
    expect(matchWaitingMatter(db, "dingtalk", "alice", text)).toBe(id);
    expect(matchWaitingMatter(db, "dingtalk", "bob", text)).toBeNull();
    expect(matchWaitingMatter(db, "demo-im", "alice", text)).toBeNull();
  });

  test("two matters that fit equally well: neither is picked", async () => {
    const db = await open();
    waitFor(db, "复查安卓支付日志");
    waitFor(db, "把安卓支付日志发给财务");
    expect(matchWaitingMatter(db, "dingtalk", "alice", "安卓支付日志已查完")).toBeNull();
  });
});

describe("through triage", () => {
  const say = (db: RunnerDatabase, id: string, at: Date, text: string, quotedId = "") => {
    const line: SourceEventLine = {
      type: "event", id, occurred_at: at.toISOString(), chat: { key: "chat-a", type: "direct", label: "Alice" }, thread_key: "",
      sender: { key: "alice", name: "Alice" }, is_self: false, text, truncated: false, reply_target: { chat: "chat-a" }, hints: quotedId ? { quoted_message_id: quotedId } : {}, url: null
    };
    const stored = ingestInboxEvent(db, line, { source: "dingtalk", selfIds: ["u-self"], now: at });
    if (stored.status !== "stored") throw new Error(stored.status);
    return stored;
  };
  /** 分拣模型固定给一条回复草稿的结论；ref 是它自己指认的事项。 */
  const triage = async (db: RunnerDatabase, event: { eventId: number; inboxChatId: number }, at: Date, ref?: (prompt: string) => string) => {
    const model = (async (request) => ({ model: "fake/triage", inputTokens: 1, outputTokens: 1, output: { summary: "", decisions: [{
      event_refs: [`e${event.eventId}`], conclusion: "reply_draft", reason: "对方在问", purpose: "回复", draft: "我看一下。", risk: "low", confidence: 0.8,
      ...(ref ? { matter: { ref: ref(request.userPrompt) } } : {})
    }] } })) as TriageModel;
    const job = buildTriageJob(db, getInboxChat(db, event.inboxChatId)!, at);
    const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: () => at, rules: { compiled: "", hash: "" } });
    expect(result.status).toBe("applied");
    return db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals where origin = 'inbox'").all().map((row) => getActionProposal(db, row.id)!);
  };
  /** 一件在等 Alice 的事：有她的原话，也有一张还没发的草稿。 */
  const waitingWithDraft = (db: RunnerDatabase, topic: string, draft: string) => {
    const id = waitFor(db, topic);
    addMatterIntent(db, { matterId: id, kind: "original", requester: "dingtalk:alice", rawQuote: topic, sourceText: topic });
    linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: draft, role: "draft" });
    return id;
  };

  test("an unrelated question from the same person leaves the waiting matter alone and still gets its own reply draft", async () => {
    const db = await open();
    const old = waitingWithDraft(db, COUPON, "old-draft");
    const before = readMatterView(db, old);
    const at = new Date(START + 12 * DAY);
    const event = say(db, "q1", at, RELEASE_QUESTION);
    const proposals = await triage(db, event, at);
    expect(readMatterView(db, old)).toEqual(before);
    expect(draftStaleness(db, "pi_action_proposal", "old-draft").stale).toBe(false);
    expect(matterForEntity(db, "external_event", event.eventId)).toBeNull();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ status: "proposed", evidence_refs: [`external_event:${event.eventId}`], actions: [{ type: "message.reply_draft" }] });
  });

  test("a real answer several days later wakes the matter once, even when it is triaged again", async () => {
    const db = await open();
    const id = waitingWithDraft(db, "等 Alice 确认 PAY-1024 回调重复通知的原因", "old-draft");
    const at = new Date(START + 5 * DAY);
    const event = say(db, "a1", at, "PAY-1024 查到了，是重试没有去重");
    await triage(db, event, at);
    attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [event.eventId],
      segment: [{ event_id: event.eventId, sender_name: "Alice", text: "PAY-1024 查到了，是重试没有去重" }], now: at });
    const view = readMatterView(db, id)!;
    expect(view.status).toBe("in_progress");
    expect(view.events.filter((item) => item.needs_decision).map((item) => item.kind)).toEqual(["waited_reply"]);
    expect(matterForEntity(db, "external_event", event.eventId)).toBe(id);
    expect(draftStaleness(db, "pi_action_proposal", "old-draft").stale).toBe(true);
  });

  test("the model naming the matter still works when the words do not overlap", async () => {
    const db = await open();
    const id = waitFor(db, COUPON);
    const event = say(db, "a1", new Date(START + DAY), "弄好了，你再试试");
    await triage(db, event, new Date(START + DAY), (prompt) => /(m\d+)（[^）]*）继续用与测试账户/.exec(prompt)![1]!);
    expect(matterForEntity(db, "external_event", event.eventId)).toBe(id);
    expect(readMatterView(db, id)!.status).toBe("in_progress");
  });

  const about = (db: RunnerDatabase, title: string, eventId: number) => {
    db.sqlite.run("update external_events set inbox_status = 'covered' where id = ?", [eventId]);
    const { id } = createMatter(db, { title, originKind: "inbox_proposal", status: "in_progress" });
    linkEntity(db, { matterId: id, entityType: "external_event", entityId: eventId, role: "context" });
    return id;
  };

  test("a quoted message decides over matching words", async () => {
    const db = await open();
    const at = new Date(START + DAY);
    const asked = say(db, "p1", new Date(START), "登录页的按钮颜色要不要跟着改？");
    const quoted = about(db, "登录页按钮", asked.eventId);
    const waiting = waitFor(db, "复查安卓支付日志");
    const event = say(db, "p2", at, "这个先改，安卓支付日志我晚点看\n> 引用 Alice：登录页的按钮颜色要不要跟着改？");
    await triage(db, event, at);
    expect(matterForEntity(db, "external_event", event.eventId)).toBe(quoted);
    expect(readMatterView(db, waiting)!.status).toBe("waiting_others");
  });

  test("the quoted message's id decides when two messages read the same, or when the quote text is missing", async () => {
    const db = await open();
    const same = "新包发了，帮忙看下有没有问题";
    const first = about(db, "支付页", say(db, "p1", new Date(START), same).eventId);
    about(db, "登录页", say(db, "p2", new Date(START + 60_000), same).eventId);
    const waiting = waitFor(db, "复查安卓支付日志");
    const withText = say(db, "p3", new Date(START + DAY), `可以了\n> 引用 Alice：${same}`, "p1");
    await triage(db, withText, new Date(START + DAY));
    expect(matterForEntity(db, "external_event", withText.eventId)).toBe(first);
    const idOnly = say(db, "p4", new Date(START + 2 * DAY), "可以了，安卓支付日志我晚点看", "p1");
    await triage(db, idOnly, new Date(START + 2 * DAY));
    expect(matterForEntity(db, "external_event", idOnly.eventId)).toBe(first);
    expect(readMatterView(db, waiting)!.status).toBe("waiting_others");
  });
});
