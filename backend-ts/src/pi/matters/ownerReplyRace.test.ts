/** 主人在事项会话的回合跑到一半（或开始之前）自己回了对方：旧回合不能把已经了结的事翻出来，别的活照办。全部是构造数据，模型的决定由测试给定。 */
import { describe, expect, test } from "bun:test";
import { setAppPushActive } from "../../app/appPushRecipients.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import type { SourceEventLine } from "../inbox/sourceEvent.ts";
import { entrustMatter } from "./entrustedMatter.ts";
import { runMatterSessions, type MatterDecide } from "./matterSession.ts";
import { addMatterIntent, appendMatterEvent, linkEntity, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { attachTriageMessages } from "./matterTriage.ts";
import { createMatterTools } from "./matterTools.ts";
import { MATTER_AMENDED_EVENT } from "./ownerMatterTools.ts";

const openDatabase = useTestDatabase("owner-reply-race-");
const START = Date.now() - 3_600_000;
const at = (sec: number) => new Date(START + sec * 1000);
type ChatType = "direct" | "group";

/** 有一台能收推送的手机，推给主人的话都会落成通知记录。 */
async function open(): Promise<RunnerDatabase> {
  const db = await openDatabase();
  setAppPushActive(db, true);
  db.sqlite.run("insert into app_devices(id,name,token_hash,scope,push_token,created_at) values('phone','phone','hash','app','fake',?)", [at(0).toISOString()]);
  return db;
}
function say(db: RunnerDatabase, id: string, sec: number, sender: string, text: string, type: ChatType = "direct") {
  const line: SourceEventLine = {
    type: "event", id, occurred_at: at(sec).toISOString(), chat: { key: "chat-a", type, label: "chat-a" }, thread_key: "",
    sender: { key: sender, name: `${sender}-name` }, is_self: sender === "u-self", text, truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: null
  };
  const stored = ingestInboxEvent(db, line, { source: "demo-im", selfIds: ["u-self"], now: at(sec) });
  if (stored.status !== "stored") throw new Error(stored.status);
  return stored;
}
const ownerReplies = (db: RunnerDatabase, sec = 60, text = "在后台的发布页，我刚帮你开了", type: ChatType = "direct") => say(db, `self-${sec}`, sec, "u-self", text, type);
const call = async (db: RunnerDatabase, name: string, input: Record<string, unknown>, source = "pi_main"): Promise<Record<string, any>> =>
  (await createMatterTools(db, { source, checkModel: async () => ({ model: "fake", inputTokens: 0, outputTokens: 0, output: { kind: "none", question: "" } }) as never })
    .find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never)).details as Record<string, any>;
const drafts = (db: RunnerDatabase) => db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals order by rowid").all()
  .map((row) => getActionProposal(db, row.id)!).map((row) => ({ status: row.status, evidence: row.evidence_refs }));
const actionable = (db: RunnerDatabase) => drafts(db).filter((row) => row.status === "proposed");
const notices = (db: RunnerDatabase) => db.sqlite.query<{ summary: string }, []>("select summary from pi_notification_intents order by id").all().map((row) => row.summary);

/** 跑一个回合。回合里抛的错（包括断言）会被会话运行时接住变成 failed，所以在这里查。 */
async function turn(db: RunnerDatabase, decide: MatterDecide) {
  const result = await runMatterSessions(db, { decide });
  expect(result).toMatchObject({ status: "ran", reason: "", fallback: 0 });
  return result;
}

/** Alice 问了一句，分拣交给事项会话。 */
function asked(db: RunnerDatabase, type: ChatType = "direct") {
  const event = say(db, "m1", 0, "alice", "安卓的灰度开关在哪里配？", type);
  return entrustMatter(db, { title: "灰度开关", source: "demo-im", chatId: event.inboxChatId, projectId: "", eventIds: [event.eventId], now: at(1) });
}
/** 会话起草了回复，等主人发；她又补了一句，会话要再看一遍。 */
async function drafted(db: RunnerDatabase, type: ChatType = "direct") {
  const id = asked(db, type);
  await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "在后台的发布页。" }); });
  follow(db, id, "m2", 10, "急用", type);
  expect(actionable(db)).toHaveLength(1);
  return id;
}
function follow(db: RunnerDatabase, id: number, key: string, sec: number, text: string, type: ChatType = "direct") {
  const event = say(db, key, sec, "alice", text, type);
  attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [event.eventId], segment: [{ event_id: event.eventId, sender_name: "alice", text }], now: at(sec) });
  return event.eventId;
}
/** 回合停在模型做决定之前，等 during 发生完，再执行它按旧情况做的决定。 */
async function pausedTurn(db: RunnerDatabase, during: () => void, decide: () => Promise<unknown>) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const run = turn(db, async (_db, prompt) => {
    prompts.push(prompt);
    started.resolve();
    await resume.promise;
    await decide();
  });
  await started.promise;
  during();
  resume.resolve();
  return { result: await run, prompts };
}

const STALE: Array<[string, Record<string, unknown>]> = [
  ["draft_reply", { text: "在后台的发布页，改完要等五分钟。" }],
  ["matter_ask_user", { question: "要不要现在回 Alice？" }],
  ["matter_set_status", { status: "in_progress", reason: "等主人发回复" }],
  ["matter_deliver", { mode: "push", text: "给 Alice 的回复写好了。", owner_action: "点一下发送" }]
];

describe("the owner answered, so a decision made on the older facts changes nothing", () => {
  test.each(STALE)("%s from a turn that was already running", async (tool, input) => {
    const db = await open();
    const id = await drafted(db);
    const { result, prompts } = await pausedTurn(db, () => {
      ownerReplies(db);
      expect(readMatterView(db, id)!.status).toBe("done");
    }, () => call(db, tool, { matter_id: id, ...input }));
    expect(result.waiting).toBe(0);
    expect(prompts).toHaveLength(1);
    expect(actionable(db)).toEqual([]);
    expect(readMatterView(db, id)!.status).toBe("done");
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db)).toEqual([]);
    expect((await runMatterSessions(db, { decide: async () => { throw new Error("must not wake again"); } })).reason).toBe("idle");
    expect(readMatterView(db, id)!.status).toBe("done");
  });

  test.each(STALE)("%s from a turn that started after the reply, on the messages before it", async (tool, input) => {
    const db = await open();
    const id = await drafted(db);
    ownerReplies(db);
    await turn(db, async (_db, prompt) => {
      expect(prompt).toContain("the owner already replied");
      await call(db, tool, { matter_id: id, ...input });
    });
    expect(actionable(db)).toEqual([]);
    expect(readMatterView(db, id)!.status).toBe("done");
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db)).toEqual([]);
  });

  test("a reply that lands before the first draft: the draft is dropped, and the rest of that turn cannot reopen the matter", async () => {
    const db = await open();
    const id = asked(db);
    await pausedTurn(db, () => ownerReplies(db, 2), async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "在后台的发布页。" })).toMatchObject({ drafted: false });
      await call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "等主人发回复" });
      await call(db, "matter_ask_user", { matter_id: id, question: "要不要现在回 Alice？" });
    });
    expect(actionable(db)).toEqual([]);
    expect(readMatterView(db, id)!.status).toBe("done");
    expect(notices(db)).toEqual([]);
  });
});

describe("what the owner's reply does not settle goes on as usual", () => {
  test("a newer question gets its own draft and may still need the owner", async () => {
    const db = await open();
    const id = await drafted(db);
    ownerReplies(db);
    await turn(db, async () => { await call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" }); });
    const next = follow(db, id, "m3", 120, "那 iOS 的开关呢？");
    await turn(db, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "iOS 在同一页。" })).toMatchObject({ drafted: true });
      await call(db, "matter_ask_user", { matter_id: id, question: "iOS 的开关要不要一起打开？" });
    });
    expect(actionable(db)).toEqual([{ status: "proposed", evidence: [`external_event:${next}`] }]);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
    expect(notices(db)).toEqual(["iOS 的开关要不要一起打开？"]);
  });

  test("a newer question the running turn has not seen is left to the next turn, not answered with the old draft", async () => {
    const db = await open();
    const id = await drafted(db);
    await pausedTurn(db, () => { ownerReplies(db); follow(db, id, "m3", 120, "那 iOS 的开关呢？"); }, () => call(db, "draft_reply", { matter_id: id, text: "在后台的发布页。" }));
    expect(actionable(db)).toEqual([]);
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual(["那 iOS 的开关呢？"]);
  });

  test("while a draft is still waiting, a follow-up rewrites that card instead of adding a second one", async () => {
    const db = await open();
    const id = await drafted(db);
    await turn(db, async () => {
      const again = await call(db, "draft_reply", { matter_id: id, text: "马上" });
      expect(again).toMatchObject({ drafted: false });
      await call(db, "draft_update", { draft_id: again.draft_id, text: "在后台的发布页，马上帮你开。" });
    });
    expect(actionable(db)).toHaveLength(1);
  });

  test("in a group, answering someone else keeps the draft and the question", async () => {
    const db = await open();
    const id = await drafted(db, "group");
    await pausedTurn(db, () => ownerReplies(db, 60, "@bob-name 你那边先等等", "group"), () => call(db, "matter_ask_user", { matter_id: id, question: "要不要现在回 Alice？" }));
    expect(actionable(db)).toHaveLength(1);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
    expect(notices(db)).toEqual(["要不要现在回 Alice？"]);
  });

  test("an execution task still running, or something the owner asked for, keeps the matter askable", async () => {
    const db = await open();
    insertProject(db);
    const running = await drafted(db);
    linkEntity(db, { matterId: running, entityType: "issue", entityId: insertIssue(db, { status: "in_progress" }), role: "execution" });
    await pausedTurn(db, () => ownerReplies(db), () => call(db, "matter_ask_user", { matter_id: running, question: "修的时候要停服务，可以吗？" }));
    expect(readMatterView(db, running)!.status).toBe("waiting_user");

    const second = await open();
    const amended = await drafted(second);
    addMatterIntent(second, { matterId: amended, kind: "owner_amendment", requester: "owner", rawQuote: "顺便把 iOS 也开了", sourceText: "顺便把 iOS 也开了" });
    appendMatterEvent(second, { matterId: amended, kind: MATTER_AMENDED_EVENT, dedupeKey: "amended", needsDecision: true, now: at(20) });
    await pausedTurn(second, () => ownerReplies(second), () => call(second, "matter_ask_user", { matter_id: amended, question: "iOS 开到多少比例？" }));
    expect(notices(second)).toEqual(["iOS 开到多少比例？"]);
  });

  test("the owner can reopen it from their own chat", async () => {
    const db = await open();
    const id = await drafted(db);
    ownerReplies(db);
    await call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "主人说接着办" }, "runner_chat");
    expect(readMatterView(db, id)!.status).toBe("in_progress");
  });
});
