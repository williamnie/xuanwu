/** 主人在事项会话的回合跑到一半（或开始之前）自己回了对方：旧回合不能把已经了结的事翻出来，别的活照办。全部是构造数据，模型的决定由测试给定。 */
import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { insertIssue, insertProject } from "../../testing/harness.ts";
import { actionable, asked, at, call, drafted, follow, NO_QUESTION, notices, ownerReplies, pausedTurn, say, turn, useMatterChat } from "../../testing/matterChat.ts";
import { proposeEntrustedIssue } from "./entrustedMatter.ts";
import { runMatterSessions } from "./matterSession.ts";
import { syncMatterStatus } from "./matterStatusSync.ts";
import { addMatterIntent, appendMatterEvent, createMatter, linkEntity, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { attachTriageMessages } from "./matterTriage.ts";
import { MATTER_AMENDED_EVENT } from "./ownerMatterTools.ts";

const open = useMatterChat("owner-reply-race-");

const STALE: Array<[string, Record<string, unknown>]> = [
  ["draft_reply", { text: "在后台的发布页，改完要等五分钟。" }],
  ["matter_ask_user", { question: "要不要现在回 Alice？" }],
  ["matter_set_status", { status: "in_progress", reason: "等主人发回复" }],
  ["matter_set_status", { status: "waiting_others", reason: "等 Alice 确认" }],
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

  test("someone else's question in another chat is not answered by the reply to Alice", async () => {
    const db = await open();
    const id = await drafted(db);
    const bob = say(db, "b1", 20, "bob", "这个开关会影响支付吗？", "direct", "chat-b");
    attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [bob.eventId], segment: [{ event_id: bob.eventId, sender_name: "bob", text: "这个开关会影响支付吗？" }], now: at(20) });
    await pausedTurn(db, () => ownerReplies(db), () => call(db, "matter_ask_user", { matter_id: id, question: "Bob 问会不会影响支付，怎么回？" }));
    syncMatterStatus(db, id);
    expect(notices(db)).toEqual(["Bob 问会不会影响支付，怎么回？"]);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
  });

  test("a task card counts as other work when this session raised it, not when a newer message did", async () => {
    const push = { mode: "push", text: "任务卡出好了。", owner_action: "点一下任务卡" };
    const own = await open();
    const raised = await drafted(own);
    await pausedTurn(own, () => ownerReplies(own), async () => {
      proposeEntrustedIssue(own, { matterId: raised, body: "把开关修好", now: new Date() });
      await call(own, "matter_deliver", { matter_id: raised, ...push });
    });
    expect(notices(own)).toEqual(["任务卡出好了。"]);

    const db = await open();
    const id = await drafted(db);
    await pausedTurn(db, () => {
      ownerReplies(db);
      follow(db, id, "m3", 120, "顺便修一下 iOS 的开关");
      createActionProposal(db, { id: "newer-card", origin: "inbox", skill_run_id: "triage", source_item_ids: ["inbox_chat:1"], evidence_refs: [], status: "proposed", summary: "修 iOS 开关",
        actions: [{ type: "issue.create", risk: "high", requires_approval: true, payload: { title: "修 iOS 开关" } }] });
      linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: "newer-card", role: "origin", now: new Date(Date.now() + 1_000) });
    }, () => call(db, "matter_deliver", { matter_id: id, mode: "push", text: "Alice 在等灰度开关的说明。", owner_action: "回一下 Alice" }));
    expect(notices(db)).toEqual([]);
  });

  test("what the owner starts in their own chat after replying is not closed by the next sync", async () => {
    const db = await open();
    const id = await drafted(db);
    ownerReplies(db);
    expect(readMatterView(db, id)!.status).toBe("done");
    await call(db, "matter_ask_user", { matter_id: id, question: "iOS 的开关要不要也开？" }, "runner_chat");
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
  });

  test("the owner can reopen it from their own chat", async () => {
    const db = await open();
    const id = await drafted(db);
    ownerReplies(db);
    await call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "主人说接着办" }, "runner_chat");
    expect(readMatterView(db, id)!.status).toBe("in_progress");
  });
});

describe("the owner answers while the delivery check is still running", () => {
  const ASK = { mode: "push", text: "Alice 在等灰度开关的说明。", owner_action: "回一下 Alice" };
  /** 原话和汇报里都对得上，没有别的事发生就会补问出去。 */
  const STUCK = { kind: "blocked", asked: "灰度开关", left: "灰度开关", question: "能把后台地址发我吗？" };

  test("the request to act is not sent", async () => {
    const db = await open();
    const id = await drafted(db);
    let done: Record<string, any> = {};
    await turn(db, async () => { done = await call(db, "matter_deliver", { matter_id: id, ...ASK }, "pi_main", async () => { ownerReplies(db); return NO_QUESTION(); }); });
    expect(done).toMatchObject({ mode: "brief", downgraded_from: "push" });
    expect(readMatterView(db, id)!.status).toBe("done");
    expect(actionable(db)).toEqual([]);
    expect(notices(db)).toEqual([]);
  });

  test("a question the check itself came up with is dropped; the finished task's result still goes out", async () => {
    const db = await open();
    insertProject(db);
    const id = await drafted(db);
    linkEntity(db, { matterId: id, entityType: "issue", entityId: insertIssue(db, { status: "done" }), role: "execution" });
    const result = { matter_id: id, mode: "push", text: "灰度开关修好了，已经部署。" };
    await turn(db, async () => { await call(db, "matter_deliver", result, "pi_main", async () => { ownerReplies(db); return STUCK; }); });
    expect(notices(db)).toEqual(["灰度开关修好了，已经部署。"]);
    expect(JSON.stringify(readMatterView(db, id)!.events)).not.toContain(STUCK.question);
  });

  test("a newer message that arrives in the same moment is left to the next turn", async () => {
    const db = await open();
    const id = await drafted(db);
    await turn(db, async () => { await call(db, "matter_deliver", { matter_id: id, ...ASK }, "pi_main", async () => {
      ownerReplies(db);
      follow(db, id, "m3", 120, "那 iOS 的开关呢？");
      return NO_QUESTION();
    }); });
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual(["那 iOS 的开关呢？"]);
  });

  test("without a reply in between, the request goes out with the check's question", async () => {
    const db = await open();
    const id = await drafted(db);
    await turn(db, async () => { await call(db, "matter_deliver", { matter_id: id, ...ASK }, "pi_main", async () => STUCK); });
    expect(db.sqlite.query<{ text: string }, []>("select text from app_messages").all().map((row) => row.text)).toEqual([`Alice 在等灰度开关的说明。\n${STUCK.question}`]);
    expect(actionable(db)).toHaveLength(1);
  });
});

describe("which messages the owner's reply covers: who it was said to, and when it was really said", () => {
  /** 群里 Alice 的草稿等着发，Bob 也在这件事里问了一句（没有草稿）。 */
  async function groupWithBob(db: RunnerDatabase) {
    const id = await drafted(db, "group");
    const bob = say(db, "b1", 20, "bob", "这个开关会影响支付吗？", "group");
    attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [bob.eventId], segment: [{ event_id: bob.eventId, sender_name: "bob-name", text: "这个开关会影响支付吗？" }], now: at(20) });
    return id;
  }

  test("in a group, the person who was answered is still not brought up again", async () => {
    const db = await open();
    const id = await drafted(db, "group");
    await pausedTurn(db, () => ownerReplies(db, 60, "@alice-name 帮你开了", "group"), () => call(db, "matter_ask_user", { matter_id: id, question: "要不要现在回 Alice？" }));
    expect(notices(db)).toEqual([]);
    expect(readMatterView(db, id)!.status).toBe("done");
  });

  test.each([
    ["names both of them", "@alice-name @bob-name 开了，不影响支付", []],
    ["names nobody, which counts for everyone as it does for drafts", "开了，不影响支付", []],
    ["quotes Alice", "开了\n> 引用 alice-name：急用", ["Bob 那边怎么回？"]]
  ])("in a group, a reply that %s", async (_name, text, asked) => {
    const db = await open();
    const id = await groupWithBob(db);
    await pausedTurn(db, () => ownerReplies(db, 60, text, "group"), () => call(db, "matter_ask_user", { matter_id: id, question: "Bob 那边怎么回？" }));
    expect(notices(db)).toEqual(asked);
  });

  test("a card the owner marked as handled covers only the person it was about", async () => {
    for (const [withBob, asked] of [[true, ["还要回吗？"]], [false, []]] as const) {
      const db = await open();
      const id = withBob ? await groupWithBob(db) : await drafted(db, "group");
      const card = db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals where status = 'proposed'").get()!.id;
      await pausedTurn(db, () => { rejectActionProposal(db, card, "user:mobile", "handled"); }, () => call(db, "matter_ask_user", { matter_id: id, question: "还要回吗？" }));
      expect(notices(db)).toEqual([...asked]);
    }
  });

  test("a message that was sent after the owner's reply but recorded before it is still open", async () => {
    const db = await open();
    const id = await drafted(db);
    follow(db, id, "m3", 120, "那 iOS 的开关呢？");
    await pausedTurn(db, () => ownerReplies(db, 60), () => call(db, "matter_ask_user", { matter_id: id, question: "iOS 的开关要不要也开？" }));
    expect(notices(db)).toEqual(["iOS 的开关要不要也开？"]);
  });

  test("the late duplicate draft does not make the old push valid either, even with a newer draft on the table", async () => {
    const db = await open();
    const id = await drafted(db);
    await pausedTurn(db, () => {
      ownerReplies(db, 60);
      const newer = follow(db, id, "m3", 120, "那 iOS 的开关呢？");
      createActionProposal(db, { id: "newer-draft", origin: "inbox", skill_run_id: "triage", source_item_ids: ["inbox_chat:1"], evidence_refs: [`external_event:${newer}`], status: "proposed", summary: "回 iOS",
        actions: [{ type: "message.reply_draft", risk: "high", requires_approval: true, payload: { inbox_chat_id: 1, external_event_id: newer, draft: "我看下。" } }] });
      linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: "newer-draft", role: "draft" });
    }, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "安卓开了。" })).toMatchObject({ drafted: false });
      await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "Alice 在等灰度开关的说明。", owner_action: "回一下 Alice" });
    });
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual(["那 iOS 的开关呢？"]);
  });

  test("the late duplicate draft does not close the matter over her newer question", async () => {
    const db = await open();
    const id = asked(db);
    await pausedTurn(db, () => { ownerReplies(db, 60); follow(db, id, "m3", 120, "那 iOS 的开关呢？"); }, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "安卓开了。" })).toMatchObject({ drafted: false });
    });
    expect(["done", "dropped"]).not.toContain(readMatterView(db, id)!.status);
    await turn(db, async () => { await call(db, "matter_ask_user", { matter_id: id, question: "iOS 的开关要不要也开？" }); });
    expect(notices(db)).toEqual(["iOS 的开关要不要也开？"]);
  });

  test("while waiting on someone, the late duplicate draft does not put her delivery back to waiting", async () => {
    const db = await open();
    const { id } = createMatter(db, { title: "会员筛选器", originKind: "commitment", status: "waiting_others", now: at(1) });
    const first = say(db, "t1", 0, "alice", "会员列表筛选器明天做好");
    db.sqlite.run("update matters set waiting_person_key = 'demo-im:alice', waiting_topic = '会员列表筛选器明天做好' where id = ?", [id]);
    linkEntity(db, { matterId: id, entityType: "external_event", entityId: first.eventId, role: "context", now: at(1) });
    addMatterIntent(db, { matterId: id, kind: "original", requester: "demo-im:alice", rawQuote: "会员列表筛选器明天做好", sourceText: "会员列表筛选器明天做好", sourceRef: `external_event:${first.eventId}`, now: at(1) });
    follow(db, id, "t2", 10, "会员列表筛选器可以多选吗？");
    await pausedTurn(db, () => { ownerReplies(db, 20, "可以"); follow(db, id, "t3", 120, "会员列表筛选器做好了，你看下"); }, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "可以。" })).toMatchObject({ drafted: false });
    });
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)!.status).toBe("in_progress");
    await turn(db, async () => { await call(db, "matter_ask_user", { matter_id: id, question: "Alice 说做好了，要不要现在验收？" }); });
    syncMatterStatus(db, id);
    expect(notices(db)).toEqual(["Alice 说做好了，要不要现在验收？"]);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
  });
});

test("review3: replying to Alice must not silence Bob's open question in the same group", async () => {
  const db = await open();
  const id = await drafted(db, "group");
  const text = "Does the switch affect billing?";
  const bob = say(db, "b1", 20, "bob", text, "group");
  attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [bob.eventId],
    segment: [{ event_id: bob.eventId, sender_name: "bob-name", text }], now: at(20) });
  const refs = [`external_event:${bob.eventId}`];
  createActionProposal(db, { id: "bob-card", origin: "inbox", skill_run_id: "triage",
    source_item_ids: [`inbox_chat:${bob.inboxChatId}`], evidence_refs: refs, status: "proposed", summary: text,
    actions: [{ type: "message.reply_draft", risk: "high", requires_approval: true, payload: {
      inbox_chat_id: bob.inboxChatId, external_event_id: bob.eventId, draft: "Checking." } }] }, at(21));
  linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: "bob-card", role: "draft", now: at(21) });
  await pausedTurn(db, () => ownerReplies(db, 60, "@alice-name I enabled your switch.", "group"),
    () => call(db, "matter_ask_user", { matter_id: id, question: "How should I answer Bob about billing?" }));
  expect(actionable(db)).toEqual([{status:"proposed",evidence:refs}]);
  expect(notices(db)).toEqual(["How should I answer Bob about billing?"]);
  expect(readMatterView(db,id)!.status).toBe("waiting_user");
});
test("review3: a late duplicate draft must not move an earlier answer past a newer question", async () => {
  const db = await open();
  const id = await drafted(db);
  await pausedTurn(db, () => {
    ownerReplies(db, 60, "The Android switch is enabled.");
    follow(db,id,"m3",120,"Can I enable iOS too?");
  }, () => call(db,"draft_reply",{matter_id:id,text:"Android is enabled."}));
  expect(pendingMatterEvents(db).map(e=>e.payload.text)).toEqual(["Can I enable iOS too?"]);
  await turn(db,async()=>{
    await call(db,"draft_reply",{matter_id:id,text:"I will check iOS."});
    await call(db,"matter_ask_user",{matter_id:id,question:"Enable iOS too?"});
  });
  expect(actionable(db)).toHaveLength(1);
  expect(notices(db)).toEqual(["Enable iOS too?"]);
});
