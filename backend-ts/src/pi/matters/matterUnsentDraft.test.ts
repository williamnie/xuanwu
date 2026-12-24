/** 回复草稿没发出去就关掉了（会话撤回、主人不要、规则拦下、被任务卡顶替）：不说这句话了，不等于这件事不办了。全部是构造数据，模型的决定由测试给定。 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { updatePiAction } from "../../db/repositories/pi/actions.ts";
import { createActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { actionable, asked, call, DELIVERED, follow, notices, ownerReplies, promised, TASK, turn, useMatterChat } from "../../testing/matterChat.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { deduplicateInboxProposals } from "../inbox/proposalDedup.ts";
import { voidMatterDraft } from "./matterDrafts.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { raiseMatterActionResults } from "./matterActionResults.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { appendMatterEvent, createMatter, mergeMatters, pendingMatterEvents, readMatterView, setMatterStatus, type MatterStatus } from "./matterStore.ts";
import { matchWaitingMatter } from "./matterWaiting.ts";
import { amendMatter } from "./ownerMatterTools.ts";

const open = useMatterChat("matter-unsent-");
const matter = (db: RunnerDatabase, id: number) => readMatterView(db, id)!;
const card = (db: RunnerDatabase) => db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals where status = 'proposed' order by rowid desc limit 1").get()!.id;
const draftReply = (db: RunnerDatabase, id: number, text = "可以。") => call(db, "draft_reply", { matter_id: id, text });
const ENDED = ["done", "dropped"];
const submit = (db: RunnerDatabase, id: number, reason: string) => (createPendingPiAction(db, { source: "pi_main", conversationID: matterConversationId(id) },
  { actionType: "system.restart", payload: { reason }, rationale: reason }) as { action_id: string }).action_id;
const finish = (db: RunnerDatabase, action: string) => updatePiAction(db, action, { status: "completed", result_json: JSON.stringify({ ok: true }) });

afterEach(() => { setSystemTime(); });

const CLOSED: Array<[string, (db: RunnerDatabase) => unknown]> = [
  ["the session withdraws it", (db) => voidMatterDraft(db, { draftId: card(db), reason: "过时了" })],
  ["the owner withdraws it", (db) => voidMatterDraft(db, { draftId: card(db), reason: "owner voided draft", actor: "user:mobile" })],
  ["the owner discards it", (db) => rejectActionProposal(db, card(db), "user:mobile", "discard")],
  ["the owner says no to it", (db) => rejectActionProposal(db, card(db), "user:mobile", "user_ignore")],
  ["a rule blocks it", (db) => rejectActionProposal(db, card(db), "inbox_autonomy", "rule_deny")],
  ["a task card replaces it", (db) => rejectActionProposal(db, card(db), "inbox_triage_dedup", "superseded_by_task")]
];

describe("a reply draft closed without being sent", () => {
  test.each(CLOSED)("%s: we still wait for what she promised, and her delivery comes back to this matter", async (_name, close) => {
    const db = await open();
    const id = promised(db);
    await turn(db, async () => { await draftReply(db, id); });
    close(db);
    for (let round = 0; round < 2; round += 1) {
      expect(matter(db, id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:alice", waiting_topic: TASK, closed_at: "" });
      syncMatterLinks(db);
    }
    expect(matchWaitingMatter(db, "demo-im", "alice", DELIVERED)).toBe(id);
    follow(db, id, "t3", 3_000, DELIVERED, "direct", new Date(Date.now() + 1_000));
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("in_progress");
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual([DELIVERED]);
  });

  test.each(CLOSED)("%s: a matter that was only about that reply is still put away", async (_name, close) => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => { await draftReply(db, id); });
    close(db);
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("dropped");
  });

  test("an earlier question the owner answered does not hide that the second draft was withdrawn", async () => {
    const db = await open();
    const id = promised(db);
    await turn(db, async () => { await draftReply(db, id); });
    ownerReplies(db, 20, "可以");
    expect(matter(db, id).status).toBe("waiting_others");
    follow(db, id, "t3", 3_000, "要不要支持搜索？", "direct", new Date());
    await turn(db, async () => { await draftReply(db, id, "要。"); });
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("in_progress");
    voidMatterDraft(db, { draftId: card(db), reason: "她说不用了" });
    syncMatterLinks(db);
    expect(matter(db, id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:alice" });
  });

  test("when the owner says no to a draft, the message it answered is settled, but something she delivered meanwhile is not", async () => {
    const db = await open();
    const id = promised(db);
    const question = pendingMatterEvents(db)[0]!;
    createActionProposal(db, { id: "triage-reply", origin: "inbox", skill_run_id: "s", source_item_ids: ["inbox_chat:1"], status: "proposed", summary: "回复",
      evidence_refs: [`external_event:${question.payload.event_id}`], actions: [{ type: "message.reply_draft", risk: "low", requires_approval: true, payload: { draft: "可以", inbox_chat_id: 1 } }] });
    syncMatterLinks(db);
    follow(db, id, "t3", 30, DELIVERED);
    expect(pendingMatterEvents(db)).toHaveLength(2);
    rejectActionProposal(db, "triage-reply", "user:mobile", "user_ignore");
    expect(ENDED).not.toContain(matter(db, id).status);
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual([DELIVERED]);
  });
});

describe.each([["she still owes us something", promised], ["nobody owes anything", asked]] as const)("while the session is still on it, %s", (_name, start) => {
  test("withdrawing a draft and writing it again keeps the matter open for the new one", async () => {
    const db = await open();
    const id = start(db);
    await turn(db, async () => {
      await draftReply(db, id);
      await call(db, "draft_void", { draft_id: card(db), reason: "重写" });
      syncMatterLinks(db);
      expect(ENDED).not.toContain(matter(db, id).status);
      expect(await draftReply(db, id, "可以做成多选。")).toMatchObject({ drafted: true });
    });
    syncMatterLinks(db);
    expect(ENDED).not.toContain(matter(db, id).status);
    expect(actionable(db)).toHaveLength(1);
  });

  test("a later word on where it stands wins over the withdrawn draft", async () => {
    const db = await open();
    const id = start(db);
    await turn(db, async () => {
      await draftReply(db, id);
      await call(db, "draft_void", { draft_id: card(db), reason: "先查清" });
      await call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "还在查" });
    });
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("in_progress");
  });

  test("a question to the owner stays open when the draft next to it goes away", async () => {
    const db = await open();
    const id = start(db);
    await turn(db, async () => {
      await draftReply(db, id, "我问下。");
      await call(db, "matter_ask_user", { matter_id: id, question: "要做成多选吗？" });
    });
    voidMatterDraft(db, { draftId: card(db), reason: "等主人定" });
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("waiting_user");
    expect(notices(db)).toEqual(["要做成多选吗？"]);
  });

  test("every approved action reports back to an open matter, one after another", async () => {
    const db = await open();
    ensureDefaultPiAgent(db);
    const id = start(db);
    const actions: string[] = [];
    await turn(db, async () => {
      await draftReply(db, id);
      await call(db, "draft_void", { draft_id: card(db), reason: "先看配置" });
      actions.push(submit(db, id, "看配置"), submit(db, id, "再看日志"));
    });
    for (const [index, action] of actions.entries()) {
      syncMatterLinks(db);
      finish(db, action);
      syncMatterLinks(db);
      await turn(db, async (_db, prompt) => {
        expect(prompt).toContain(action);
        expect(ENDED).not.toContain(matter(db, id).status);
        if (index === actions.length - 1) await draftReply(db, id, "查过了，可以。");
        else await call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" });
      });
      syncMatterLinks(db);
      expect(ENDED).not.toContain(matter(db, id).status);
    }
    expect(actionable(db)).toHaveLength(1);
  });

  test("a result already handed back but not yet read keeps it open, even when the owner says no to a draft", async () => {
    const db = await open();
    ensureDefaultPiAgent(db);
    const id = start(db);
    let action = "";
    await turn(db, async () => { await draftReply(db, id); action = submit(db, id, "看配置"); await call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" }); });
    finish(db, action);
    expect(raiseMatterActionResults(db)).toEqual([id]);
    rejectActionProposal(db, card(db), "user:mobile", "user_ignore");
    syncMatterLinks(db);
    expect(ENDED).not.toContain(matter(db, id).status);
    expect(pendingMatterEvents(db).map((event) => event.payload.action_id)).toEqual([action]);
  });

  test("another message nobody has read yet keeps it open, whoever closes the draft", async () => {
    for (const [, close] of CLOSED) {
      const db = await open();
      const id = start(db);
      await turn(db, async () => { await draftReply(db, id); });
      follow(db, id, "m9", 30, "另外，入口能不能放首页？");
      close(db);
      syncMatterLinks(db);
      expect(ENDED).not.toContain(matter(db, id).status);
      expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual(["另外，入口能不能放首页？"]);
    }
  });
});

/** 与 POST /matters/:id/status 相同的两步。 */
function reopen(db: RunnerDatabase, id: number) {
  setMatterStatus(db, id, "open", undefined, { reopen: true });
  appendMatterEvent(db, { matterId: id, kind: "owner_status", dedupeKey: `reopened:${id}`, payload: { status: "open" } });
}

test("a matter the owner opened again, or added something to, is not put away by the old draft", async () => {
  for (const again of [reopen, (db: RunnerDatabase, id: number) => amendMatter(db, { matterId: id, words: "再查下 iOS", quote: "再查下 iOS", sourceRef: "chat_turn:x" })]) {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => { await draftReply(db, id); });
    rejectActionProposal(db, card(db), "user:mobile", "discard");
    expect(matter(db, id).status).toBe("dropped");
    again(db, id);
    syncMatterLinks(db);
    if (pendingMatterEvents(db).length > 0) await turn(db, async () => { await call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" }); });
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe("open");
  }
});

describe("everything recorded in the same millisecond", () => {
  // 回合外、草稿一关事情就作废了，这时只有主人在自己的对话里才能再打开它。
  const status = (db: RunnerDatabase, id: number) => call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "还在查" }, "runner_chat");
  const withdraw = async (db: RunnerDatabase) => { voidMatterDraft(db, { draftId: card(db), reason: "先查清" }); };
  const discard = async (db: RunnerDatabase) => { rejectActionProposal(db, card(db), "user:mobile", "discard"); };
    const question = (db: RunnerDatabase, id: number) => call(db, "matter_ask_user", { matter_id: id, question: "要做成多选吗？" }, "runner_chat");
  type Step = (db: RunnerDatabase, id: number) => Promise<unknown> | void;
  test.each<[string, Step[], MatterStatus]>([
    ["a status after the draft was withdrawn wins", [withdraw, status], "in_progress"],
    ["a status before the draft was withdrawn does not", [status, withdraw], "dropped"],
    ["the owner opening it after the draft was discarded wins", [discard, reopen], "open"],
    ["the owner opening it before the draft was discarded does not", [reopen, discard], "dropped"],
    ["a question after the draft was withdrawn stays open", [withdraw, question], "waiting_user"],
    ["a question before the draft was withdrawn stays open too", [question, withdraw], "waiting_user"]
  ])("%s", async (_name, steps, expected) => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => { await draftReply(db, id); });
    setSystemTime(new Date());
    for (const step of steps) await step(db, id);
    for (let round = 0; round < 2; round += 1) {
      syncMatterLinks(db);
      expect(matter(db, id).status).toBe(expected);
    }
  });

  test.each([["after", true], ["before", false]])("her message recorded %s the draft was closed", async (_name, later) => {
    const db = await open();
    const id = promised(db);
    await turn(db, async () => { await draftReply(db, id); });
    const now = new Date();
    setSystemTime(now);
    // 分拣用的是它开始时的时间，可能比草稿关掉还早。
    const deliver = () => follow(db, id, "t3", 3_000, DELIVERED, "direct", new Date(now.getTime() - 5_000));
    if (!later) deliver();
    await withdraw(db);
    if (later) deliver();
    syncMatterLinks(db);
    expect(matter(db, id).status).toBe(later ? "in_progress" : "waiting_others");
    expect(pendingMatterEvents(db).map((event) => event.payload.text)).toEqual([DELIVERED]);
  });
});

test.each([
  ["a reply draft", (db: RunnerDatabase, id: number) => draftReply(db, id), "修灰度开关"],
  ["an earlier task card", (db: RunnerDatabase, id: number) => call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "等主人点卡" }).then(() => taskCard(db, "task-1", 1, "修灰度开关")), "修灰度开关按钮"]
])("a task card that replaces %s on the same matter keeps it open", async (_name, first, title) => {
  const db = await open();
  const id = asked(db);
  await turn(db, async () => { await first(db, id); });
  syncMatterLinks(db);
  const event = follow(db, id, "m2", 20, "灰度开关点了没反应，帮忙修一下");
  taskCard(db, "task-2", event, title);
  const result = deduplicateInboxProposals(db, { chatId: 1, eventIds: [event], matterId: id, newConclusion: "triage_issue", newProposalId: "task-2", title });
  expect([...result.supersededProposalIds, ...result.mergedProposalIds]).toHaveLength(1);
  for (let round = 0; round < 2; round += 1) {
    expect(ENDED).not.toContain(matter(db, id).status);
    expect(matter(db, id).links.filter((link) => link.entity_id === "task-2")).toMatchObject([{ role: "origin" }]);
    syncMatterLinks(db);
  }
  expect(actionable(db)).toHaveLength(1);
});

function taskCard(db: RunnerDatabase, id: string, eventId: number, title: string) {
  return createActionProposal(db, { id, origin: "inbox", skill_run_id: "s", source_item_ids: ["inbox_chat:1"], status: "proposed", summary: title, evidence_refs: [`external_event:${eventId}`],
    actions: [{ type: "issue.create", risk: "high", requires_approval: true, payload: { title, body: title, inbox_chat_id: 1 } }] });
}

describe("a matter merged into another one", () => {
  const keep = (db: RunnerDatabase) => createMatter(db, { title: "同一件事", originKind: "owner_chat", status: "in_progress" }).id;

  test.each([["still waiting for approval", false], ["finished but not handed back", true]])("an action from two merges back, %s, still reports once to the one that is left", async (_name, finished) => {
    const db = await open();
    ensureDefaultPiAgent(db);
    const id = asked(db);
    let action = "";
    await turn(db, async () => { await draftReply(db, id); await call(db, "draft_void", { draft_id: card(db), reason: "先看配置" }); action = submit(db, id, "看配置"); });
    const [middle, last] = [keep(db), keep(db)];
    mergeMatters(db, id, middle);
    mergeMatters(db, middle, last);
    if (finished) finish(db, action);
    syncMatterLinks(db);
    expect(matter(db, last).status).toBe("in_progress");
    if (!finished) finish(db, action);
    expect(raiseMatterActionResults(db)).toEqual([last]);
    expect(raiseMatterActionResults(db)).toEqual([]);
    syncMatterLinks(db);
    expect(matter(db, last).status).toBe("in_progress");
    expect(pendingMatterEvents(db).map((event) => event.payload.action_id)).toEqual([action]);
  });

  test("a turn that withdraws a draft and then merges can go on in the one that is left", async () => {
    const db = await open();
    const id = asked(db);
    const kept = keep(db);
    await turn(db, async () => {
      await draftReply(db, id);
      await call(db, "draft_void", { draft_id: card(db), reason: "重写" });
      await call(db, "matter_merge", { from: id, into: kept, reason: "同一件事" });
      syncMatterLinks(db);
      expect(matter(db, kept).status).toBe("in_progress");
      expect(await draftReply(db, kept, "可以做成多选。")).toMatchObject({ drafted: true });
    });
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
    expect(actionable(db)).toHaveLength(1);
  });
});

// Codex 复核时给的，原样保留。
test("approval return keeps the replacement draft on an active matter", async () => {
  const db = await open();
  ensureDefaultPiAgent(db);
  const id = asked(db);
  let action = "";
  await turn(db, async () => {
    await draftReply(db, id);
    await call(db, "draft_void", { draft_id: card(db), reason: "check first" });
    action = (createPendingPiAction(db, { source: "pi_main", conversationID: matterConversationId(id) },
      { actionType: "system.restart", payload: { reason: "test" }, rationale: "test" }) as { action_id: string }).action_id;
  });
  syncMatterLinks(db);
  updatePiAction(db, action, { status: "completed", result_json: "{}" });
  syncMatterLinks(db);
  let during = "";
  await turn(db, async () => { during = matter(db,id).status; await draftReply(db,id,"Checked."); });
  syncMatterLinks(db);
  expect(actionable(db)).toHaveLength(1);
  expect([during,matter(db,id).status]).not.toContain("dropped");
});

test("an unrelated open card must not keep a declined clarification pending", async()=>{
  const db=await open(),id=promised(db);
  const question=pendingMatterEvents(db)[0]!;
  const second=follow(db,id,"another",30,DELIVERED);
  for(const [key,eid] of [["a",question.payload.event_id],["b",second]] as const){
    createActionProposal(db,{id:key,origin:"inbox",skill_run_id:"s",source_item_ids:["inbox_chat:1"],status:"proposed",summary:"reply",
      evidence_refs:["external_event:"+eid],actions:[{type:"message.reply_draft",risk:"low",requires_approval:true,payload:{inbox_chat_id:1,draft:key}}]});
  }
  syncMatterLinks(db);
  expect(pendingMatterEvents(db)).toHaveLength(2);
  rejectActionProposal(db,"a","user:mobile","user_ignore");
  syncMatterLinks(db);
  expect(actionable(db)).toHaveLength(1);
  expect(pendingMatterEvents(db).map(e=>e.payload.text)).toEqual([DELIVERED]);
});

test("an explicit later in_progress in the same millisecond wins",async()=>{
  const db=await open(),id=asked(db);
  const {createMatterTools}=await import("./matterTools.ts");
  await turn(db,async()=>{
    await draftReply(db,id);
    const now=new Date();
    voidMatterDraft(db,{draftId:card(db),reason:"checking",now});
    await createMatterTools(db,{source:"pi_main",now:()=>now}).find(t=>t.name==="matter_set_status")!.execute("t",
      {matter_id:id,status:"in_progress",reason:"checking"} as never,undefined,undefined,undefined as never);
  });
  expect(matter(db,id).status).toBe("in_progress");
  syncMatterLinks(db);
  expect(matter(db,id).status).toBe("in_progress");
});
test.each([false,true])("sync during merge preserves approval until claimed, finished=%s", async(finished)=>{
 const {createMatter,mergeMatters}=await import("./matterStore.ts");
 const db=await open(),id=asked(db);
 ensureDefaultPiAgent(db);
 let action="";
 await turn(db,async()=>{
   await draftReply(db,id);
   await call(db,"draft_void",{draft_id:card(db),reason:"check"});
   action=submit(db,id,"check");
 });
 const kept=createMatter(db,{title:"same request",originKind:"owner_chat",status:"in_progress"}).id;
 mergeMatters(db,id,kept);
 if(finished)finish(db,action);
 syncMatterLinks(db);
 const state=matter(db,kept).status;
 if(!finished)finish(db,action);
 const raised=raiseMatterActionResults(db);
 expect({state,raised}).toEqual({state:"in_progress",raised:[kept]});
 expect(raiseMatterActionResults(db)).toEqual([]);
});
test.each([true,false])("two draft closures and one status share a timestamp, reverse=%s",async(reverse)=>{
 const {linkEntity}=await import("./matterStore.ts");
 const {say}=await import("../../testing/matterChat.ts");
 const db=await open(),id=asked(db);
 await turn(db,async()=>{await draftReply(db,id)});
 const a=card(db);
 const bob=say(db,"b1",20,"bob","Question B","direct","chat-b");
 linkEntity(db,{matterId:id,entityType:"external_event",entityId:bob.eventId,role:"context"});
 const b=createActionProposal(db,{id:"b",origin:"inbox",skill_run_id:"s",source_item_ids:["inbox_chat:"+bob.inboxChatId],status:"proposed",summary:"reply",evidence_refs:["external_event:"+bob.eventId],actions:[{type:"message.reply_draft",risk:"low",requires_approval:true,payload:{inbox_chat_id:bob.inboxChatId,draft:"draft"}}]}).id;
 syncMatterLinks(db);
 expect(matter(db,id).links.some(l=>l.entity_id===b && l.role==="draft")).toBe(true);
 setSystemTime(new Date());
 rejectActionProposal(db,reverse?b:a,"user:mobile","discard");
 await call(db,"matter_set_status",{matter_id:id,status:"in_progress",reason:"checking"});
 rejectActionProposal(db,reverse?a:b,"user:mobile","discard");
 syncMatterLinks(db);
 expect(matter(db,id).status).toBe("dropped");
});
