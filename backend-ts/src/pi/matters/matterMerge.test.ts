/** 把一件事并进还在办的另一件：并进来之前就有了下落的只作记录，留下的这件照原样继续；合并之后发生的才算。全部是构造数据，模型的决定由测试给定。 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { cancelIssue, retryIssue } from "../../db/repositories/issueActions.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { createActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { insertIssue, insertProject } from "../../testing/harness.ts";
import { asked, call, noTurn, notices, ownerReplies, promised, say, TASK, turn, useMatterChat } from "../../testing/matterChat.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { entrustMatter } from "./entrustedMatter.ts";
import { voidMatterDraft } from "./matterDrafts.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { createMatter, findLink, linkEntity, mergeMatters, readMatterView, type MatterStatus } from "./matterStore.ts";
import { attachTriageMessages } from "./matterTriage.ts";

const open = useMatterChat("matter-merge-");
const matter = (db: RunnerDatabase, id: number) => readMatterView(db, id)!;
const card = (db: RunnerDatabase) => db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals where status = 'proposed' order by rowid desc limit 1").get()!.id;
const live = (db: RunnerDatabase) => createMatter(db, { title: "还在办的", originKind: "owner_chat", status: "in_progress" }).id;
const quiet = (db: RunnerDatabase, id: number) => turn(db, async () => { await call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" }); });
const draft = (db: RunnerDatabase, id: number) => turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "可以。" }); });
const merge = (db: RunnerDatabase, from: number, into: number) => call(db, "matter_merge", { from, into, reason: "同一件事" });

function task(db: RunnerDatabase, id: number, status: string): number {
  insertProject(db);
  const issue = Number(insertIssue(db, { status }));
  linkEntity(db, { matterId: id, entityType: "issue", entityId: issue, role: "execution" });
  return issue;
}

type Step = (db: RunnerDatabase, id: number) => Promise<unknown>;
const ENDED: Array<[string, Step, MatterStatus]> = [
  ["its draft was withdrawn", async (db, id) => { await draft(db, id); voidMatterDraft(db, { draftId: card(db), reason: "不用了" }); }, "dropped"],
  ["the owner said no to its draft", async (db, id) => { await draft(db, id); rejectActionProposal(db, card(db), "user:mobile", "user_ignore"); }, "dropped"],
  ["the owner said no to its task card", async (db, id) => {
    await quiet(db, id);
    createActionProposal(db, { id: "task", origin: "inbox", skill_run_id: "s", source_item_ids: ["inbox_chat:1"], status: "proposed", summary: "重复的", evidence_refs: [],
      actions: [{ type: "issue.create", risk: "high", requires_approval: true, payload: { title: "重复的", body: "重复的" } }] });
    linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: "task", role: "origin" });
    rejectActionProposal(db, "task", "user:mobile", "user_ignore");
  }, "dropped"],
  ["its duplicate task was cancelled", async (db, id) => { await quiet(db, id); cancelIssue(db, task(db, id, "todo"), "duplicate"); }, "dropped"],
  ["its task was finished", async (db, id) => { await quiet(db, id); task(db, id, "done"); }, "done"],
  ["the owner had already replied", async (db, id) => { await draft(db, id); ownerReplies(db, 60); }, "done"]
];

describe.each(ENDED)("merging in a matter where %s", (_name, end, was) => {
  test.each<[string, (db: RunnerDatabase) => Promise<number>, MatterStatus]>([
    ["work in progress", async (db) => live(db), "in_progress"],
    ["an open question to the owner", async (db) => { const id = live(db); await call(db, "matter_ask_user", { matter_id: id, question: "用哪个配置？" }); return id; }, "waiting_user"],
    ["a wait for a colleague", async (db) => {
      const id = live(db);
      say(db, `b${id}`, 0, "bob", "我来改");
      await call(db, "matter_set_status", { matter_id: id, status: "waiting_others", person: "bob", topic: "改配置", reason: "等 Bob" });
      return id;
    }, "waiting_others"]
  ])("leaves %s as it was", async (_state, start, status) => {
    const db = await open();
    const from = asked(db);
    await end(db, from);
    syncMatterLinks(db);
    expect(matter(db, from).status).toBe(was);
    const middle = await start(db);
    await merge(db, from, middle);
    syncMatterLinks(db);
    expect(matter(db, middle).status).toBe(status);
    // 再并一次，更早那件的下落也还是记录。
    const last = await start(db);
    mergeMatters(db, middle, last);
    for (let round = 0; round < 2; round += 1) {
      syncMatterLinks(db);
      expect(matter(db, last).status).toBe(status);
    }
  });
});

describe("what happens after the merge still counts", () => {
  test.each<[string, (db: RunnerDatabase, issue: number) => unknown, MatterStatus]>([
    ["finished", (db, issue) => db.sqlite.run("update issues set status = 'done' where id = ?", [issue]), "done"],
    ["cancelled", (db, issue) => cancelIssue(db, issue, "不做了"), "dropped"]
  ])("a task that came along and is then %s", async (_name, end, status) => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    const issue = task(db, from, "todo");
    const kept = live(db);
    await merge(db, from, kept);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
    end(db, issue);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe(status);
  });

  test.each<[string, string, MatterStatus]>([
    ["done", "done", "done"], ["done", "cancelled", "dropped"], ["cancelled", "done", "done"], ["cancelled", "cancelled", "dropped"]
  ])("a task that was %s before the merge, started again after it, and is then %s", async (before, after, status) => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    const issue = task(db, from, "todo");
    updateIssue(db, issue, { status: before });
    const kept = live(db);
    await merge(db, from, kept);
    updateIssue(db, issue, { priority: 3 });
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
    retryIssue(db, issue);
    updateIssue(db, issue, { status: after });
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe(status);
  });

  test("a draft that came along and is then discarded, when nothing else is left", async () => {
    const db = await open();
    const from = asked(db);
    await draft(db, from);
    const kept = live(db);
    await merge(db, from, kept);
    rejectActionProposal(db, card(db), "user:mobile", "discard");
    expect(matter(db, kept).status).toBe("dropped");
  });
});

describe("a draft closed after the merge", () => {
  test("does not take the live matter's own question with it, whatever the other one had said in between", async () => {
    const db = await open();
    const from = asked(db);
    const kept = live(db);
    await call(db, "matter_ask_user", { matter_id: kept, question: "用哪个配置？" });
    await turn(db, async () => {
      await call(db, "draft_reply", { matter_id: from, text: "可以。" });
      await call(db, "matter_set_status", { matter_id: from, status: "in_progress", reason: "等主人发" });
    });
    await merge(db, from, kept);
    voidMatterDraft(db, { draftId: card(db), reason: "不用了" });
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("waiting_user");
  });

  test("goes back to waiting for what a colleague promised here, though the other matter was closed", async () => {
    const db = await open();
    const kept = promised(db);
    await draft(db, kept);
    const from = live(db);
    await call(db, "matter_close", { matter_id: from, summary: "做完了", evidence_refs: ["external_event:1"], requirements: [{ asked: "x", evidence: "x", met: true }] });
    await merge(db, from, kept);
    voidMatterDraft(db, { draftId: card(db), reason: "不用了" });
    syncMatterLinks(db);
    expect(matter(db, kept)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:alice", waiting_topic: TASK });
  });

  test("waits for an approval that was asked for before the merge", async () => {
    const db = await open();
    ensureDefaultPiAgent(db);
    const from = live(db);
    createPendingPiAction(db, { source: "pi_main", conversationID: matterConversationId(from) }, { actionType: "system.restart", payload: { reason: "看配置" }, rationale: "看配置" });
    const kept = asked(db);
    await draft(db, kept);
    await merge(db, from, kept);
    voidMatterDraft(db, { draftId: card(db), reason: "先看配置" });
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
  });
});

/** 收件箱卡片建出来时不挂，等下一轮同步才按依据的消息归到那件事上。 */
function unlinked(db: RunnerDatabase, id: string, matterId: number, extra: Record<string, unknown> = {}): void {
  const message = matter(db, matterId).links.find((link) => link.entity_type === "external_event")!.entity_id;
  createActionProposal(db, { id, origin: "inbox", skill_run_id: "triage", source_item_ids: [`inbox_chat:${matterId}`], status: "proposed", summary: id,
    evidence_refs: [`external_event:${message}`], actions: [{ type: "message.reply_draft", risk: "low", requires_approval: true, payload: { draft: "可以。", inbox_chat_id: 1 } }], ...extra });
  expect(findLink(db, "pi_action_proposal", id)).toBeNull();
}

describe("what had not been linked yet when the matters were merged", () => {
  test.each<[string, MatterStatus]>([["discard", "dropped"], ["user_ignore", "dropped"], ["handled", "done"]])("a card still open then counts when the owner closes it later: %s", async (reason, status) => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    unlinked(db, "late", from);
    const kept = live(db);
    await merge(db, from, kept);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
    rejectActionProposal(db, "late", "user:mobile", reason);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe(status);
  });

  test("a finished task and its declined \"done\" reply are history too", async () => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    insertProject(db);
    const issue = Number(insertIssue(db, { status: "done" }));
    unlinked(db, "task", from, { status: "approved", actions: [{ type: "issue.create", risk: "high", requires_approval: true, payload: { title: "x", body: "x" }, execution_status: "completed", result: { id: issue } }] });
    const reply = `inbox-completion-reply:issue:${issue}`;
    unlinked(db, reply, from);
    rejectActionProposal(db, reply, "user:mobile", "user_ignore");
    const kept = live(db);
    await merge(db, from, kept);
    syncMatterLinks(db);
    expect([findLink(db, "issue", issue)?.matter_id, findLink(db, "pi_action_proposal", reply)?.matter_id]).toEqual([kept, kept]);
    expect(matter(db, kept).status).toBe("in_progress");
  });

  test("merging does not touch what belongs to other matters", async () => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    const other = live(db);
    const said = say(db, "o1", 5, "bob", "另一件事");
    attachTriageMessages(db, { matterId: other, conclusion: "reply_draft", eventIds: [said.eventId], segment: [{ event_id: said.eventId, sender_name: "bob", text: "另一件事" }] });
    unlinked(db, "theirs", other);
    rejectActionProposal(db, "theirs", "user:mobile", "user_ignore");
    await merge(db, from, live(db));
    expect(findLink(db, "pi_action_proposal", "theirs")).toBeNull();
    expect(matter(db, other).status).toBe("in_progress");
  });
});

describe("what the owner had already answered when the matters were merged", () => {
  const follow = (db: RunnerDatabase, id: number, sec = 20) => {
    const said = say(db, `f${id}`, sec, "alice", "iOS 能单独开吗？");
    attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [said.eventId], segment: [{ event_id: said.eventId, sender_name: "alice", text: "iOS 能单独开吗？" }] });
  };
  const ask = (db: RunnerDatabase, id: number) => turn(db, async () => { await call(db, "matter_ask_user", { matter_id: id, question: "iOS 单独开吗？" }); });
  const handle = (db: RunnerDatabase) => rejectActionProposal(db, card(db), "user:mobile", "handled");
  const expectAsked = (db: RunnerDatabase, id: number) => { expect(notices(db)).toEqual(["iOS 单独开吗？"]); expect(matter(db, id).status).toBe("waiting_user"); };

  test.each<[string, (db: RunnerDatabase) => unknown]>([["handled the card", handle], ["replied in the chat", (db) => ownerReplies(db, 60)]])("a question the merged-in matter brings along is not asked again after the owner %s", async (_name, answer) => {
    const db = await open();
    const from = asked(db);
    await draft(db, from);
    follow(db, from);
    answer(db);
    const kept = live(db);
    await merge(db, from, kept);
    await noTurn(db);
    expect(notices(db)).toEqual([]);
    expect(matter(db, kept).status).toBe("in_progress");
  });

  test("the same when that card had not been linked yet", async () => {
    const db = await open();
    const from = asked(db);
    unlinked(db, "late", from);
    rejectActionProposal(db, "late", "user:mobile", "handled");
    const kept = live(db);
    await merge(db, from, kept);
    await noTurn(db);
    expect(notices(db)).toEqual([]);
    expect(matter(db, kept).status).toBe("in_progress");
  });

  test.each([1, 2])("a chat reply about the other matter does not answer this one, after %d merges", async (times) => {
    const db = await open();
    const from = asked(db);
    await draft(db, from);
    const kept = live(db);
    follow(db, kept);
    ownerReplies(db, 60);
    expect(matter(db, from).status).toBe("done");
    if (times === 2) {
      const middle = live(db);
      await merge(db, from, middle);
      await merge(db, middle, kept);
    } else await merge(db, from, kept);
    await ask(db, kept);
    expectAsked(db, kept);
  });

  test("the live matter's own earlier answer does not cover what the other one asks", async () => {
    const db = await open();
    const kept = asked(db);
    await draft(db, kept);
    const from = live(db);
    follow(db, from);
    handle(db);
    await call(db, "matter_set_status", { matter_id: kept, status: "in_progress", reason: "接着办" });
    await merge(db, from, kept);
    await ask(db, kept);
    expectAsked(db, kept);
  });

  test("nor when that earlier answer had not been linked yet", async () => {
    const db = await open();
    const kept = asked(db);
    await quiet(db, kept);
    unlinked(db, "late", kept);
    const from = live(db);
    follow(db, from);
    rejectActionProposal(db, "late", "user:mobile", "handled");
    await merge(db, from, kept);
    await ask(db, kept);
    expectAsked(db, kept);
  });

  test("an answer given after the merge covers both", async () => {
    const db = await open();
    const from = asked(db);
    await draft(db, from);
    const kept = live(db);
    follow(db, kept);
    await merge(db, from, kept);
    await turn(db, async () => { handle(db); await call(db, "matter_ask_user", { matter_id: kept, question: "iOS 单独开吗？" }); });
    expect(notices(db)).toEqual([]);
  });
});

describe("a live matter merged into one whose own card was closed but not linked yet", () => {
  async function closedCard(db: RunnerDatabase, reason = "discard"): Promise<number> {
    const kept = asked(db);
    await quiet(db, kept);
    unlinked(db, "old", kept);
    rejectActionProposal(db, "old", "user:mobile", reason);
    return kept;
  }

  test.each<[string, string, MatterStatus]>([
    ["discard", "discard", "dropped"], ["discard", "handled", "done"], ["user_ignore", "handled", "done"], ["handled", "discard", "dropped"]
  ])("old card: %s; the open card it receives decides: %s", async (old, reason, status) => {
    const db = await open();
    const said = say(db, "b1", 5, "bob", "另一件事");
    const from = entrustMatter(db, { title: "另一件事", source: "demo-im", chatId: said.inboxChatId, projectId: "", eventIds: [said.eventId], now: new Date() });
    await draft(db, from);
    const kept = await closedCard(db, old);
    expect([matter(db, kept).status, findLink(db, "pi_action_proposal", "old")]).toEqual(["in_progress", null]);
    await merge(db, from, kept);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
    rejectActionProposal(db, card(db), "user:mobile", reason);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe(status);
  });

  test.each(["discard", "user_ignore", "handled"])("work without a card is not ended either: %s", async (reason) => {
    const db = await open();
    const kept = await closedCard(db, reason);
    await merge(db, live(db), kept);
    for (let round = 0; round < 2; round += 1) syncMatterLinks(db);
    expect(matter(db, kept).status).toBe("in_progress");
  });

  test.each<[string, MatterStatus]>([["discard", "dropped"], ["handled", "done"]])("when the other one was over too, its own card still ends it: %s", async (reason, status) => {
    const db = await open();
    const kept = await closedCard(db, reason);
    const from = live(db);
    cancelIssue(db, task(db, from, "todo"), "duplicate");
    expect(matter(db, from).status).toBe("dropped");
    await merge(db, from, kept);
    syncMatterLinks(db);
    expect(matter(db, kept).status).toBe(status);
  });

  test.each([false, true])("the owner is not asked again about what that card answered, only about what came after it: %s", async (later) => {
    const db = await open();
    const kept = asked(db);
    unlinked(db, "old", kept);
    rejectActionProposal(db, "old", "user:mobile", "handled");
    if (later) {
      const said = say(db, "a2", 20, "alice", "iOS 能单独开吗？");
      attachTriageMessages(db, { matterId: kept, conclusion: "reply_draft", eventIds: [said.eventId], segment: [{ event_id: said.eventId, sender_name: "alice", text: "iOS 能单独开吗？" }] });
    }
    await merge(db, live(db), kept);
    await turn(db, async () => { await call(db, "matter_ask_user", { matter_id: kept, question: "iOS 单独开吗？" }); });
    expect(notices(db)).toEqual(later ? ["iOS 单独开吗？"] : []);
    expect(matter(db, kept).status).toBe(later ? "waiting_user" : "in_progress");
  });
});

test.each([false, true])("a card that belongs to a matter not created yet is not taken by the merge, synced first: %s", async (early) => {
  const db = await open();
  const from = asked(db);
  await quiet(db, from);
  const kept = live(db);
  const [a, b, c] = ["A", "B", "C"].map((text, index) => say(db, text, 20 + index, "alice", text).eventId);
  linkEntity(db, { matterId: from, entityType: "external_event", entityId: c!, role: "context" });
  for (const [id, refs] of [["first", [a, b]], ["second", [b, c]]] as const) {
    createActionProposal(db, { id, origin: "inbox", skill_run_id: "triage", source_item_ids: ["inbox_chat:1"], status: "proposed", summary: id, evidence_refs: refs.map((ref) => `external_event:${ref}`),
      actions: [{ type: "message.reply_draft", risk: "low", requires_approval: true, payload: { draft: id, inbox_chat_id: 1 } }] });
  }
  if (early) syncMatterLinks(db);
  await merge(db, from, kept);
  if (!early) expect(findLink(db, "pi_action_proposal", "first")).toBeNull();
  syncMatterLinks(db);
  const owner = findLink(db, "pi_action_proposal", "first")!.matter_id;
  expect(owner).not.toBe(kept);
  expect(findLink(db, "pi_action_proposal", "second")!.matter_id).toBe(owner);
});

describe("a card handled before the merge, when all the clock can say is the same millisecond", () => {
  const LINUX = "Linux 也能开吗？";
  const ask = (db: RunnerDatabase, id: number) => turn(db, async () => { await call(db, "matter_ask_user", { matter_id: id, question: LINUX }); });
  const question = (db: RunnerDatabase, id: number) => {
    const said = say(db, "linux", 100, "alice", LINUX);
    attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [said.eventId], segment: [{ event_id: said.eventId, sender_name: "alice", text: LINUX }] });
  };
  const handled = (db: RunnerDatabase, id: number) => { unlinked(db, "old", id); rejectActionProposal(db, "old", "user:mobile", "handled"); };

  test("still answers the message it was about", async () => {
    setSystemTime(new Date("2026-12-23T10:00:00Z"));
    const db = await open();
    const kept = asked(db);
    db.sqlite.run("update matter_events set created_at = ? where needs_decision = 1", [new Date().toISOString()]);
    handled(db, kept);
    await merge(db, live(db), kept);
    await ask(db, kept);
    expect(notices(db)).toEqual([]);
  });

  test.each(["the live matter", "the merged-in one"])("does not answer a question that came right after it, before the merge, in %s", async (where) => {
    const db = await open();
    const own = asked(db);
    await quiet(db, own);
    const other = live(db);
    setSystemTime(Date.now() + 1000);
    handled(db, own);
    question(db, own);
    const [from, into] = where === "the live matter" ? [other, own] : [own, other];
    await merge(db, from!, into!);
    await ask(db, into!);
    expect(notices(db)).toEqual([LINUX]);
    expect(matter(db, into!).status).toBe("waiting_user");
  });

  test("a linked draft closed in the same millisecond still covers what came before it, not after", async () => {
    for (const after of [false, true]) {
      const db = await open();
      const from = asked(db);
      await draft(db, from);
      setSystemTime(Date.now() + 1000);
      if (!after) question(db, from);
      rejectActionProposal(db, card(db), "user:mobile", "handled");
      if (after) question(db, from);
      const kept = live(db);
      await merge(db, from, kept);
      await (after ? ask(db, kept) : noTurn(db));
      expect(notices(db)).toEqual(after ? [LINUX] : []);
    }
  });

  test.each(["between two merges", "after both"])("does not answer a question that came %s", async (when) => {
    const db = await open();
    const from = asked(db);
    await quiet(db, from);
    const [middle, last] = [live(db), live(db)];
    setSystemTime(Date.now() + 1000);
    handled(db, from);
    await merge(db, from, middle);
    if (when === "between two merges") question(db, middle);
    await merge(db, middle, last);
    if (when === "after both") question(db, last);
    await ask(db, last);
    expect(notices(db)).toEqual([LINUX]);
  });

  test("nor when its own matter only settles it after the merge", async () => {
    const db = await open();
    const kept = asked(db);
    await quiet(db, kept);
    const from = live(db);
    cancelIssue(db, task(db, from, "todo"), "duplicate");
    setSystemTime(Date.now() + 1000);
    handled(db, kept);
    await merge(db, from, kept);
    question(db, kept);
    await ask(db, kept);
    expect(notices(db)).toEqual([LINUX]);
    expect(matter(db, kept).status).toBe("waiting_user");
  });
});

test.each(["discard","user_ignore","handled"])("an old %s before deferred inbox linking does not end the survivor",async(reason)=>{
 const db=await open(),from=asked(db);
 await quiet(db,from);
 const kept=live(db);
 const ref=matter(db,from).links.find(x=>x.entity_type==="external_event")!.entity_id;
 createActionProposal(db,{id:"old",origin:"inbox",skill_run_id:"triage",source_item_ids:["inbox_chat:1"],status:"proposed",summary:"old question",evidence_refs:["external_event:"+ref],
   actions:[{type:"message.reply_draft",risk:"low",requires_approval:true,payload:{draft:"old answer",inbox_chat_id:1}}]});
 rejectActionProposal(db,"old","user:mobile",reason);
 expect(findLink(db,"pi_action_proposal","old")).toBeNull();
 await merge(db,from,kept);
 expect(matter(db,kept).status).toBe("in_progress");
 syncMatterLinks(db);
 expect(findLink(db,"pi_action_proposal","old")?.matter_id).toBe(kept);
 expect(matter(db,kept).status).toBe("in_progress");
});
test("a handled duplicate must not silence a separate outstanding question on the survivor",async()=>{
 const db=await open(),from=asked(db);
 await draft(db,from);
 const kept=live(db);
 const text="Can we enable iOS separately?";
 const next=say(db,"new",20,"alice",text);
 attachTriageMessages(db,{matterId:kept,conclusion:"reply_draft",eventIds:[next.eventId],segment:[{event_id:next.eventId,sender_name:"alice",text}]});
 rejectActionProposal(db,card(db),"user:mobile","handled");
 expect(matter(db,from).status).toBe("done");
 await merge(db,from,kept);
 syncMatterLinks(db);
 expect(matter(db,kept).status).toBe("in_progress");
 await turn(db,async()=>{await call(db,"matter_ask_user",{matter_id:kept,question:"Enable iOS?"})});
 expect(notices(db)).toEqual(["Enable iOS?"]);
 expect(matter(db,kept).status).toBe("waiting_user");
});

test("an active approval cannot be lost when the survivor has an unlinked discarded draft",async()=>{
 const {updatePiAction}=await import("../../db/repositories/pi/actions.ts");
 const {raiseMatterActionResults}=await import("./matterActionResults.ts");
 const db=await open(), kept=asked(db), from=live(db);
 await quiet(db,kept);
 ensureDefaultPiAgent(db);
 const act=createPendingPiAction(db,{source:"pi_main",conversationID:matterConversationId(from)},{actionType:"system.restart",payload:{reason:"test"},rationale:"test"}) as {action_id:string};
 unlinked(db,"old",kept);
 rejectActionProposal(db,"old","user:mobile","discard");
 expect(matter(db,kept).status).toBe("in_progress");
 await merge(db,from,kept);
 syncMatterLinks(db);
 updatePiAction(db,act.action_id,{status:"completed",result_json:"{}"});
 expect([matter(db,kept).status,raiseMatterActionResults(db)]).toEqual(["in_progress",[kept]]);
 expect(raiseMatterActionResults(db)).toEqual([]);
});

test.each([false,true])("same evidence attribution irrespective of early sync: %s",async(early)=>{
 const db=await open(),from=asked(db);
 await quiet(db,from);
 const other=live(db),kept=live(db);
 const a=say(db,"a",20,"alice","A").eventId;
 const b=say(db,"b",21,"alice","B").eventId;
 const c=say(db,"c",22,"alice","C").eventId;
 linkEntity(db,{matterId:other,entityType:"external_event",entityId:a,role:"context"});
 linkEntity(db,{matterId:from,entityType:"external_event",entityId:c,role:"context"});
 for(const [id,refs] of [["first",[a,b]],["second",[b,c]]] as const){
   createActionProposal(db,{id,origin:"inbox",skill_run_id:"triage",source_item_ids:["inbox_chat:1"],status:"proposed",summary:id,evidence_refs:refs.map(i=>"external_event:"+i),actions:[{type:"message.reply_draft",risk:"low",requires_approval:true,payload:{draft:id,inbox_chat_id:1}}]});
 }
 if(early)syncMatterLinks(db);
 await merge(db,from,kept);
 syncMatterLinks(db);
 expect([findLink(db,"external_event",b)?.matter_id,findLink(db,"pi_action_proposal","second")?.matter_id]).toEqual([other,other]);
});

afterEach(()=>setSystemTime());
test.each([false,true])("an explicit source status after the other card was handled cannot change which question was answered: %s",async(extra)=>{
 const db=await open(),kept=asked(db);
 await quiet(db,kept);
 const from=live(db);
 unlinked(db,"old",kept);
 const text="Enable Linux too?";
 const q=say(db,"linux",20,"alice",text);
 attachTriageMessages(db,{matterId:from,conclusion:"reply_draft",eventIds:[q.eventId],segment:[{event_id:q.eventId,sender_name:"alice",text}]});
 rejectActionProposal(db,"old","user:mobile","handled");
 setSystemTime(Date.now()+1000);
 if(extra)await call(db,"matter_set_status",{matter_id:from,status:"in_progress",reason:"Still verifying Linux"});
 await merge(db,from,kept);
 syncMatterLinks(db);
 await turn(db,async()=>{await call(db,"matter_ask_user",{matter_id:kept,question:text})});
 expect(notices(db)).toEqual([text]);
});
test.each([0,20])("a previously handled survivor card cannot answer a post-merge question, delay=%s",async(delay)=>{
 const db=await open(), kept=asked(db);
 await quiet(db,kept);
 const src=live(db);
 unlinked(db,"old",kept);
 const t=Date.now()+1000;
 setSystemTime(t);
 rejectActionProposal(db,"old","user:mobile","handled");
 await merge(db,src,kept);
 syncMatterLinks(db);
 setSystemTime(t+delay);
 const text="Enable Linux too?";
 const q=say(db,"later",100,"alice",text);
 attachTriageMessages(db,{matterId:kept,conclusion:"reply_draft",eventIds:[q.eventId],segment:[{event_id:q.eventId,sender_name:"alice",text}]});
 await turn(db,async()=>{await call(db,"matter_ask_user",{matter_id:kept,question:text})});
 expect(notices(db)).toEqual([text]);
});
