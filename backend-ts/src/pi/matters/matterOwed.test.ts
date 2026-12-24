/** 对方答应了东西还没交，中间先问了一句：主人答了那一句不等于东西交了；旧回合、重跑同步都不能把这件事弄丢或改成等别人。全部是构造数据，模型的决定由测试给定。 */
import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { actionable, at, call, follow, NO_QUESTION, notices, ownerReplies, pausedTurn, say, turn, useMatterChat } from "../../testing/matterChat.ts";
import { noteMatterLookup } from "./matterLookups.ts";
import { runMatterSessions } from "./matterSession.ts";
import { syncMatterStatus } from "./matterStatusSync.ts";
import { addMatterIntent, createMatter, linkEntity, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { matchWaitingMatter } from "./matterWaiting.ts";

const open = useMatterChat("matter-owed-");

describe("a colleague promised something and asks a question first: answering the question is not getting the thing", () => {
  const TASK = "明天实现会员列表筛选器，做好告诉你";
  const DELIVERED = "会员列表筛选器做好了，你看下";
  /** Alice 答应做筛选器，我们在等她；她先问了一句能不能多选。 */
  function promised(db: RunnerDatabase) {
    const first = say(db, "t1", 0, "alice", TASK);
    const { id } = createMatter(db, { title: TASK, originKind: "commitment", status: "waiting_others", now: at(1) });
    db.sqlite.run("update matters set waiting_person_key = 'demo-im:alice', waiting_topic = ? where id = ?", [TASK, id]);
    linkEntity(db, { matterId: id, entityType: "external_event", entityId: first.eventId, role: "context", now: at(1) });
    addMatterIntent(db, { matterId: id, kind: "original", requester: "demo-im:alice", rawQuote: TASK, sourceText: TASK, sourceRef: `external_event:${first.eventId}`, now: at(1) });
    follow(db, id, "t2", 10, "筛选器可以做成多选吗？");
    expect(readMatterView(db, id)!.status).toBe("in_progress");
    return id;
  }
  const answer = (db: RunnerDatabase) => ownerReplies(db, 20, "可以，做好了跟我说一声");
  const stillWaiting = (db: RunnerDatabase, id: number) => {
    expect(readMatterView(db, id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:alice", waiting_topic: TASK });
    expect(actionable(db)).toEqual([]);
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db)).toEqual([]);
  };
  const deliver = (db: RunnerDatabase, id: number) => {
    expect(matchWaitingMatter(db, "demo-im", "alice", DELIVERED)).toBe(id);
    follow(db, id, "t3", 3_000, DELIVERED, "direct", new Date(Date.now() + 1_000));
  };
  const close = (db: RunnerDatabase, id: number) => call(db, "matter_close", { matter_id: id, summary: "做好了", evidence_refs: ["external_event:4"], requirements: [{ asked: "筛选器", evidence: "Alice 说做好了", met: true }] });

  test.each([["says it is still waiting", true], ["says nothing about the status", false]])("the answered question is settled and the wait stays, when the session %s", async (_name, explicit) => {
    const db = await open();
    const id = promised(db);
    answer(db);
    await turn(db, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "可以。" })).toMatchObject({ drafted: false });
      if (explicit) expect(await call(db, "matter_set_status", { matter_id: id, status: "waiting_others", reason: "只确认了设计，还没做完" })).toMatchObject({ status: "waiting_others" });
    });
    stillWaiting(db, id);
    expect((await runMatterSessions(db, { decide: async () => { throw new Error("must not wake"); } })).reason).toBe("idle");

    deliver(db, id);
    let woke = 0;
    await turn(db, async () => { woke += 1; await close(db, id); });
    expect((await runMatterSessions(db, { decide: async () => { woke += 1; } })).reason).toBe("idle");
    expect(woke).toBe(1);
    expect(readMatterView(db, id)!.status).toBe("done");
  });

  test("the same when the owner answers later, with the session's draft still on the card", async () => {
    const db = await open();
    const id = promised(db);
    await turn(db, async () => {
      expect(await call(db, "draft_reply", { matter_id: id, text: "可以。" })).toMatchObject({ drafted: true });
      await call(db, "matter_set_status", { matter_id: id, status: "waiting_others", reason: "等她做完" });
    });
    answer(db);
    stillWaiting(db, id);
  });

  test.each([
    ["matter_ask_user", { question: "要不要现在回 Alice？" }],
    ["matter_set_status", { status: "in_progress", reason: "等主人发回复" }],
    ["matter_deliver", { mode: "push", text: "给 Alice 的回复写好了。", owner_action: "点一下发送" }]
  ])("a stale %s about the answered question still changes nothing", async (tool, input) => {
    const db = await open();
    const id = promised(db);
    await pausedTurn(db, () => answer(db), async () => {
      await call(db, "draft_reply", { matter_id: id, text: "可以。" });
      await call(db, tool, { matter_id: id, ...input });
    });
    stillWaiting(db, id);
  });

  test("once the thing is delivered, a thank-you from the owner does not start the wait again", async () => {
    const db = await open();
    const closed = promised(db);
    await turn(db, async () => { await close(db, closed); });
    ownerReplies(db, 20, "收到，谢谢");
    expect(readMatterView(db, closed)!.status).toBe("done");

    const second = await open();
    const over = promised(second);
    await turn(second, async () => {
      await call(second, "matter_set_status", { matter_id: over, status: "in_progress", reason: "东西收到了，剩下我们自己验收" });
      await call(second, "draft_reply", { matter_id: over, text: "收到，谢谢。" });
    });
    ownerReplies(second, 20, "收到，谢谢");
    expect(readMatterView(second, over)!.status).toBe("in_progress");
  });

  test("review: stale wait cannot reroute future replies to another person", async () => {
    const db = await open();
    say(db,"bob1",0,"bob","other topic");
    const id = promised(db);
    await pausedTurn(db, () => answer(db), async () => {
      await call(db,"draft_reply",{matter_id:id,text:"yes"});
      await call(db,"matter_set_status",{matter_id:id,status:"waiting_others",person:"bob",topic:"different topic",reason:"stale decision"});
    });
    expect(matchWaitingMatter(db,"demo-im","alice",DELIVERED)).toBe(id);
  });
  test("review: stale drop cannot discard an outstanding commitment", async () => {
    const db=await open();
    const id=promised(db);
    await pausedTurn(db, () => answer(db), async () => {
      await call(db,"draft_reply",{matter_id:id,text:"yes"});
      await call(db,"matter_set_status",{matter_id:id,status:"dropped",reason:"no need to reply"});
    });
    expect(readMatterView(db,id)!.status).toBe("waiting_others");
  });
  test("review: a newer message while delivery check is pending cannot make the OLD push valid", async () => {
    const db=await open();
    const id=promised(db);
    await turn(db,async()=>{
      await call(db,"draft_reply",{matter_id:id,text:"yes"});
      await call(db,"matter_deliver",{matter_id:id,mode:"push",owner_action:"Reply to Alice",text:"Alice needs your answer on multi-select."},"pi_main",async()=>{
        answer(db);
        expect(readMatterView(db,id)!.status).toBe("waiting_others");
        follow(db,id,"t3",3000,DELIVERED,"direct",new Date());
        expect(readMatterView(db,id)!.status).toBe("in_progress");
        return NO_QUESTION();
      });
    });
    expect(pendingMatterEvents(db)).toHaveLength(1);
    expect(notices(db)).toEqual([]);
  });
  test("review: a direct request to the owner for unrelated work survives the next sync", async () => {
    const db=await open();
    const id=promised(db);
    answer(db);
    await turn(db,async()=>{await call(db,"draft_reply",{matter_id:id,text:"yes"})});
    stillWaiting(db,id);
    await call(db,"matter_ask_user",{matter_id:id,question:"Approve a separate acceptance criterion?"},"runner_chat");
    expect(readMatterView(db,id)!.status).toBe("waiting_user");
    syncMatterStatus(db,id);
    expect(readMatterView(db,id)!.status).toBe("waiting_user");
  });

  test.each([
    ["matter_ask_user", { question: "要不要现在回 Alice？" }],
    ["matter_set_status", { status: "in_progress", reason: "等主人发回复" }],
    ["matter_set_status", { status: "waiting_others", person: "bob", topic: "别的事", reason: "旧判断" }],
    ["matter_set_status", { status: "dropped", reason: "不用回了" }],
    ["matter_deliver", { mode: "push", text: "Alice 在等你回。", owner_action: "回一下 Alice" }]
  ])("a stale %s after she has already delivered leaves the delivery to the next turn", async (tool, input) => {
    const db = await open();
    say(db, "b1", 0, "bob", "别的事");
    const id = promised(db);
    await pausedTurn(db, () => {
      answer(db);
      expect(readMatterView(db, id)!.status).toBe("in_progress");
    }, async () => {
      await call(db, "draft_reply", { matter_id: id, text: "可以。" });
      deliver(db, id);
      await call(db, tool, { matter_id: id, ...input });
    });
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)).toMatchObject({ status: "in_progress", waiting_person_key: "demo-im:alice", waiting_topic: TASK });
    expect(notices(db)).toEqual([]);
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual([DELIVERED]);
    await turn(db, async () => { await close(db, id); });
    expect(readMatterView(db, id)!.status).toBe("done");
  });

  test("a turn that has seen the newer message, and the owner in their own chat, can still change what we wait for", async () => {
    const settled = async () => {
      const db = await open();
      say(db, "b1", 0, "bob", "别的事");
      const id = promised(db);
      answer(db);
      await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "可以。" }); });
      return { db, id };
    };
    const move = { status: "waiting_others", person: "bob", topic: "筛选器改由 Bob 做", reason: "换人了" };
    const later = await settled();
    follow(later.db, later.id, "t3", 3_000, "筛选器转给 Bob 做了", "direct", new Date());
    await turn(later.db, async () => { await call(later.db, "matter_set_status", { matter_id: later.id, ...move }); });
    syncMatterStatus(later.db, later.id);
    expect(readMatterView(later.db, later.id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:bob" });

    const owner = await settled();
    await call(owner.db, "matter_set_status", { matter_id: owner.id, ...move }, "runner_chat");
    expect(readMatterView(owner.db, owner.id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:bob" });
    await call(owner.db, "matter_set_status", { matter_id: owner.id, status: "dropped", reason: "不做了" }, "runner_chat");
    syncMatterStatus(owner.db, owner.id);
    expect(readMatterView(owner.db, owner.id)!.status).toBe("dropped");
  });

  test("a question asked about her newer message survives later syncs, until the owner answers that one too", async () => {
    const db = await open();
    const id = promised(db);
    answer(db);
    await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "可以。" }); });
    follow(db, id, "t3", 3_000, "筛选器要不要支持搜索？", "direct", new Date());
    await turn(db, async () => {
      await call(db, "draft_reply", { matter_id: id, text: "我问下。" });
      await call(db, "matter_ask_user", { matter_id: id, question: "筛选器要不要支持搜索？" });
    });
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)!.status).toBe("waiting_user");
    ownerReplies(db, 3_010, "要，做好了跟我说");
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:alice" });
  });

  test("an answer given earlier does not mute a later reminder about the same wait", async () => {
    const db = await open();
    const id = promised(db);
    answer(db);
    await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "可以。" }); });
    await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "Alice 的筛选器还没动静。", owner_action: "要不要催一下" });
    expect(notices(db)).toEqual(["Alice 的筛选器还没动静。"]);
  });

  test("a link that would not open is not asked about once the owner has answered", async () => {
    const db = await open();
    const id = promised(db);
    const url = "https://docs.example.test/filter/1";
    follow(db, id, "t2b", 12, `设计在 ${url}`);
    answer(db);
    await turn(db, async () => {
      noteMatterLookup(db, id, { name: "web_fetch", args: { url }, details: {}, text: "401 Unauthorized", isError: true });
      await call(db, "draft_reply", { matter_id: id, text: "可以。" });
    });
    stillWaiting(db, id);
  });

  test("saying it is in progress while the draft waits does not let the owner's answer close it", async () => {
    const db = await open();
    const id = promised(db);
    await turn(db, async () => {
      await call(db, "draft_reply", { matter_id: id, text: "可以。" });
      await call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "等主人发回复" });
    });
    answer(db);
    syncMatterStatus(db, id);
    expect(readMatterView(db, id)).toMatchObject({ status: "in_progress", waiting_person_key: "demo-im:alice" });
  });

  test("the wait recorded before the draft was tried does not hide that the owner answered", async () => {
    const db = await open();
    const id = promised(db);
    answer(db);
    await turn(db, async () => {
      await call(db, "matter_set_status", { matter_id: id, status: "waiting_others", reason: "等她做完" });
      expect(await call(db, "draft_reply", { matter_id: id, text: "可以。" })).toMatchObject({ drafted: false });
      await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "Alice 在等你回。", owner_action: "回一下 Alice" });
    });
    stillWaiting(db, id);
  });
});
