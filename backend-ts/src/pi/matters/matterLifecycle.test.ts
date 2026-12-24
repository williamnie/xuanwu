/**
 * 事情结掉之后不会再自己醒过来（ADR-XW-0104 §8，2026-12-23 #396）。
 * 每条结案的路都要一起收尾：待决事件、没点的授权、正在跑的回合。还没人看过的变化会把它明确重新打开，不会悄悄没了。
 * 全部是构造数据，模型的决定由测试给定。
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getPiAction, updatePiAction } from "../../db/repositories/pi/actions.ts";
import { registerPiMattersRoutes } from "../../http/pi/piMattersApi.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import { createRouter } from "../../http/router.ts";
import { asked, at, call, follow, noTurn, notices, ownerReplies, say, turn, useMatterChat } from "../../testing/matterChat.ts";
import { insertIssue, insertProject } from "../../testing/harness.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { applyWithdrawals } from "../inbox/inboxWithdraw.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { recordIssueAccepted, recordIssueFailed } from "./matterIssueEvents.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { runMatterSessions } from "./matterSession.ts";
import { matterConversationId, saveMatterSession } from "./matterSessionStore.ts";
import {
  addMatterIntent, appendMatterEvent, createMatter, getMatter, linkEntity, matterForEntity, mergeMatters, ownerStopped, pendingMatterEvents, readMatterView, setMatterStatus
} from "./matterStore.ts";
import { assertMatterToolAllowed } from "./matterToolGuard.ts";
import { askUser } from "./matterTools.ts";
import { activeMatterTurns } from "./matterTurns.ts";
import { matchStoppedQuery } from "./matterWaiting.ts";
import { amendMatter, createOwnerMatterTools } from "./ownerMatterTools.ts";

const open = useMatterChat("matter-lifecycle-");
afterEach(() => { setSystemTime(); });
const CLOSED = ["done", "dropped"];
const status = (db: RunnerDatabase, id: number) => getMatter(db, id)!.status;
const submit = (db: RunnerDatabase, id: number, command = "unzip -l a.zip") => (createPendingPiAction(db, { source: "pi_main", conversationID: matterConversationId(id) },
  { actionType: "host.shell_exec", payload: { command }, rationale: "看下文件" }) as { action_id: string }).action_id;
const finish = (db: RunnerDatabase, action: string, stdout: string) => updatePiAction(db, action, { status: "completed", result_json: JSON.stringify({ stdout, exit_code: 0 }) });
const quiet = (db: RunnerDatabase, id: number) => call(db, "matter_deliver", { matter_id: id, mode: "silent", text: "" });
const MET = { summary: "看过了", evidence_refs: ["external_event:1"], requirements: [{ asked: "看", evidence: "看过", met: true }] };

async function ownerApi(db: RunnerDatabase, id: number, next: string) {
  const router = createRouter();
  registerPiMattersRoutes(router, { database: db });
  const response = await router.handle(new Request(`http://x/api/pi/matters/${id}/status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: next }) }));
  expect(response.status).toBe(200);
}
async function ownerStops(db: RunnerDatabase, id: number) {
  const words = "这个不用查了";
  const tool = createOwnerMatterTools(db, { source: "runner_chat", sourceTurn: { id: `t${id}`, userPrompt: words } }).find((item) => item.name === "matter_stop")!;
  expect((await tool.execute("s", { matter_id: id, quote: words } as never, undefined, undefined, undefined as never)).details).toMatchObject({ ok: true });
}
const withdraw = (db: RunnerDatabase, id: number) => { applyWithdrawals(db, { chatId: 1, targets: [{ ref: "m1", reason: "不需要了", matter_id: id }], who: "Alice", eventIds: [], triageRunId: 1, now: new Date() }); };

/** 从外面结掉一件事的每一条路。 */
const FROM_OUTSIDE: Array<[string, (db: RunnerDatabase, id: number) => unknown, string]> = [
  ["the person no longer needs it (triage withdraw)", withdraw, "dropped"],
  ["the owner stops it in chat", ownerStops, "dropped"],
  ["the owner drops it on the matter page", (db, id) => ownerApi(db, id, "dropped"), "dropped"],
  ["the owner marks it done on the matter page", (db, id) => ownerApi(db, id, "done"), "done"],
  ["the owner's chat closes it", (db, id) => call(db, "matter_close", { matter_id: id, ...MET }, "runner_chat"), "done"],
  ["any other code path", (db, id) => setMatterStatus(db, id, "dropped"), "dropped"]
];

describe.each(FROM_OUTSIDE)("closed from outside: %s", (_name, close, expected) => {
  test("a message nobody has handled yet does not wake it", async () => {
    const db = await open();
    const id = asked(db);
    await close(db, id);
    expect(status(db, id)).toBe(expected as never);
    expect(pendingMatterEvents(db)).toEqual([]);
    await noTurn(db);
  });

  test("an open approval is withdrawn, and approving the stale card runs nothing", async () => {
    const db = await open();
    const id = asked(db);
    let action = "";
    await turn(db, async () => { action = submit(db, id, "touch /tmp/must-not-exist"); });
    db.sqlite.run("insert into app_push_cards(id,kind,revision,pending,group_key) values(?,'action','1',1,'g')", [`action:${action}`]);
    await close(db, id);
    expect(getPiAction(db, action)!.status).toBe("rejected");
    expect(db.sqlite.query("select 1 from app_push_cards where pending = 1").get()).toBeNull();
    expect(await resolvePiActionDecision({ database: db }, { actionID: action, decision: "approve", actor: "user" })).toMatchObject({ status: "rejected" });
    await noTurn(db);
    expect(status(db, id)).toBe(expected as never);
  });

  test("a running turn is stopped, and what it decides afterwards changes nothing", async () => {
    const db = await open();
    const id = asked(db);
    let aborted = false, prompts = 0;
    const late: string[] = [];
    await runMatterSessions(db, { decide: async (_db, _prompt, current) => {
      prompts += 1;
      await close(db, id);
      await Promise.resolve();
      aborted = current.signal!.aborted;
      for (const [name, input] of [
        ["matter_ask_user", { question: "要不要继续？" }], ["matter_set_status", { status: "in_progress", reason: "还在查" }],
        ["matter_deliver", { mode: "push", text: "查到了", owner_action: "看一下" }], ["matter_close", MET], ["matter_redispatch", { instruction: "再查" }]
      ] as const) await call(db, name, { matter_id: id, ...input }).catch((error) => late.push(String(error)));
      expect(() => assertMatterToolAllowed(db, id, "host_shell")).toThrow();
    } });
    expect({ aborted, prompts }).toEqual({ aborted: true, prompts: 1 });
    expect(late).toHaveLength(5);
    expect(status(db, id)).toBe(expected as never);
    expect(notices(db)).toEqual([]);
    await noTurn(db);
  });
});

describe("closed by its own turn", () => {
  test.each([["matter_close", MET, "done"], ["matter_set_status", { status: "dropped", reason: "不相关" }, "dropped"]] as const)("%s: it may still report, but not start anything else", async (name, input, expected) => {
    const db = await open();
    const id = asked(db);
    let aborted = true;
    await turn(db, async (_db, _prompt, current) => {
      const action = submit(db, id);
      await call(db, name, { matter_id: id, ...input });
      expect(getPiAction(db, action)!.status).toBe("rejected");
      aborted = current.signal!.aborted;
      expect(() => assertMatterToolAllowed(db, id, "matter_deliver")).not.toThrow();
      for (const tool of ["host_shell", "dispatch_start", "matter_ask_user", "matter_redispatch"]) expect(() => assertMatterToolAllowed(db, id, tool)).toThrow("closed");
      expect(call(db, "matter_ask_user", { matter_id: id, question: "还要吗？" })).rejects.toThrow("closed");
      await call(db, "matter_deliver", { matter_id: id, mode: "brief", text: "看过了。" });
    });
    expect(aborted).toBe(false);
    expect(status(db, id)).toBe(expected as never);
    expect(pendingMatterEvents(db)).toEqual([]);
    await noTurn(db);
  });

  test.each([["matter_close", MET], ["matter_set_status", { status: "dropped", reason: "不相关" }]] as const)("%s: a message that arrived meanwhile keeps it open for the next turn", async (name, input) => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => {
      follow(db, id, "m2", 30, "等下，还有 iOS 呢？");
      expect(await call(db, name, { matter_id: id, ...input })).toMatchObject({ closed: false });
    });
    expect(CLOSED).not.toContain(status(db, id));
    let prompt = "";
    await turn(db, async (_db, text) => { prompt = text; await quiet(db, id); });
    expect(prompt).toContain("还有 iOS 呢");
  });

  test("a message that arrives just after it closed reopens it, and the old turn still cannot act on it", async () => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => {
      await call(db, "matter_close", { matter_id: id, ...MET });
      follow(db, id, "m2", 30, "等下，还有 iOS 呢？");
      expect(() => assertMatterToolAllowed(db, id, "host_shell")).toThrow("closed");
    });
    expect(status(db, id)).toBe("open");
    let prompt = "";
    await turn(db, async (_db, text) => { prompt = text; await call(db, "matter_close", { matter_id: id, ...MET }); });
    expect(prompt).toContain("还有 iOS 呢");
    expect(status(db, id)).toBe("done");
  });
});

describe("closed because the owner answered in the chat", () => {
  test("work the reply does not cover keeps it open: an approval, a result, something the owner added", async () => {
    const db = await open();
    const waiting = asked(db);
    let action = "";
    await turn(db, async () => { await call(db, "draft_reply", { matter_id: waiting, text: "在后台。" }); action = submit(db, waiting); });
    ownerReplies(db);
    expect(CLOSED).not.toContain(status(db, waiting));
    expect(getPiAction(db, action)!.status).toBe("pending");
    finish(db, action, "RESULT-1");
    await turn(db, async (_db, prompt) => { expect(prompt).toContain("RESULT-1"); await quiet(db, waiting); });
    syncMatterLinks(db);
    expect(status(db, waiting)).toBe("done");
  });

  test.each([["before", "done"], ["after", "open"]] as const)("a card marked handled covers what came before it, even within the same millisecond (%s)", async (when, expected) => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "在后台。" }); });
    const card = db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals").get()!.id;
    setSystemTime(Date.now() + 1000);
    if (when === "before") follow(db, id, "m2", 30, "iOS 也有吗？");
    rejectActionProposal(db, card, "user:mobile", "handled");
    if (when === "after") follow(db, id, "m2", 30, "iOS 也有吗？");
    expect(status(db, id)).toBe(expected);
    expect(pendingMatterEvents(db)).toHaveLength(when === "after" ? 1 : 0);
  });
});

describe("something new for a closed matter", () => {
  async function finished() {
    const db = await open();
    insertProject(db);
    const issue = getIssue(db, insertIssue(db, { status: "in_progress" }))!;
    const { id } = createMatter(db, { title: "修开关", originKind: "owner_chat", status: "in_progress" });
    linkEntity(db, { matterId: id, entityType: "issue", entityId: issue.id, role: "execution" });
    return { db, id, issue };
  }

  test.each(["done", "dropped"] as const)("a task that finishes after it was %s is still reported, then it goes back to closed", async (was) => {
    const { db, id, issue } = await finished();
    setMatterStatus(db, id, was);
    db.sqlite.run("update issues set status = 'failed' where id = ?", [issue.id]);
    recordIssueFailed(db, issue, { reason: "编译没过", fingerprint: "f1" });
    expect(status(db, id)).toBe("open");
    await turn(db, async (_db, prompt) => { expect(prompt).toContain("编译没过"); await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "修开关没成：编译没过。" }); });
    expect(notices(db)).toEqual(["修开关没成：编译没过。"]);
    expect(status(db, id)).toBe(was);
  });

  test("the same after the owner said to drop it: kept as history, nobody is woken", async () => {
    for (const stop of [ownerApi, async (db: RunnerDatabase, id: number) => { db.sqlite.run("update issues set status = 'cancelled'"); await ownerStops(db, id); }]) {
      const { db, id, issue } = await finished();
      await stop(db, id, "dropped");
      recordIssueAccepted(db, issue, { resultSummary: "修好了", fingerprint: "f1" });
      expect(readMatterView(db, id)!.events.at(-1)).toMatchObject({ kind: "issue_accepted", needs_decision: false });
      expect(status(db, id)).toBe("dropped");
      await noTurn(db);
      amendMatter(db, { matterId: id, words: "还是修吧", quote: "还是修吧", sourceRef: "chat_turn:x" });
      expect(ownerStopped(db, id)).toBe(false);
      expect(status(db, id)).toBe("open");
    }
  });

  test("a background question or status change cannot reopen it; the owner can", async () => {
    const db = await open();
    const id = asked(db);
    withdraw(db, id);
    expect(() => askUser(db, { matterId: id, question: "继续吗？", actor: "pi_main", now: new Date() })).toThrow("closed");
    expect(call(db, "matter_set_status", { matter_id: id, status: "in_progress", reason: "x" })).rejects.toThrow("closed");
    expect(notices(db)).toEqual([]);
    expect(status(db, id)).toBe("dropped");
    await ownerApi(db, id, "open");
    expect(status(db, id)).toBe("open");
  });

  test("merging unfinished work into a closed matter opens it; merging a finished duplicate does not", async () => {
    const db = await open();
    const kept = createMatter(db, { title: "旧的", originKind: "owner_chat", status: "in_progress" }).id;
    setMatterStatus(db, kept, "done");
    const live = asked(db);
    mergeMatters(db, live, kept);
    expect(status(db, kept)).toBe("open");
    expect(pendingMatterEvents(db)).toHaveLength(1);
    const again = await open();
    const old = createMatter(again, { title: "旧的", originKind: "owner_chat", status: "in_progress" }).id;
    setMatterStatus(again, old, "done");
    const duplicate = asked(again);
    await turn(again, async () => { await call(again, "matter_merge", { from: duplicate, into: old, reason: "同一件" }); });
    expect(status(again, old)).toBe("done");
    await noTurn(again);
  });

  test("events left pending on a closed matter by an older version are cleared, not replayed", async () => {
    const db = await open();
    const id = asked(db);
    db.sqlite.run("update matters set status = 'dropped' where id = ?", [id]);
    expect(pendingMatterEvents(db)).toHaveLength(1);
    await noTurn(db);
    expect(pendingMatterEvents(db)).toEqual([]);
  });
});

describe("what was promised arrives, and triage calls the promise withdrawn (#396)", () => {
  const TOPIC = "工作台打字机效果样式";
  async function arrived(personKnown: boolean) {
    const db = await open();
    const first = say(db, "p", 0, "alice", `${TOPIC}我明早发你`);
    const { id } = createMatter(db, { title: `Alice 明早发${TOPIC}`, originKind: "commitment", status: "waiting_others", now: at(1) });
    if (personKnown) db.sqlite.run("update matters set waiting_person_key = 'demo-im:alice', waiting_topic = ? where id = ?", [`Alice 明早发${TOPIC}`, id]);
    linkEntity(db, { matterId: id, entityType: "external_event", entityId: first.eventId, role: "context", now: at(1) });
    addMatterIntent(db, { matterId: id, kind: "original", requester: "demo-im:alice", rawQuote: TOPIC, sourceText: TOPIC, sourceRef: `external_event:${first.eventId}`, now: at(1) });
    db.sqlite.run("update inbox_chats set cursor_event_id = ? where id = ?", [first.eventId, first.inboxChatId]);
    const file = say(db, "f", 20, "alice", "[文件] 完整版.zip");
    await triage(db, file, { conclusion: "ignore", reason: "no_action_needed", matter: { ref: "m1" }, withdraw: [{ ref: "m1", reason: "已经发来了" }] });
    return { db, id };
  }
  async function triage(db: RunnerDatabase, event: { eventId: number; inboxChatId: number }, decision: Record<string, unknown>) {
    const now = new Date();
    const result = await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, event.inboxChatId)!, now), new AbortController().signal, { now: () => now, rules: { compiled: "", hash: "" },
      model: async () => ({ model: "fake", inputTokens: 1, outputTokens: 1, output: { summary: "s", decisions: [{ event_refs: [`e${event.eventId}`], risk: "low", confidence: 0.9, reason: "r", ...decision }] } }) as never });
    expect(result.status).toBe("applied");
  }

  test.each([[true, "in_progress"], [false, "waiting_others"]] as const)("it is the awaited reply, handled in one turn (who we wait for is recorded: %s)", async (known, expected) => {
    const { db, id } = await arrived(known);
    expect(status(db, id)).toBe(expected);
    let turns = 0;
    await turn(db, async (_db, prompt) => { turns += 1; expect(prompt).toContain("完整版.zip"); await call(db, "matter_close", { matter_id: id, ...MET }); });
    expect(turns).toBe(1);
    expect(status(db, id)).toBe("done");
    await noTurn(db);
  });

  test("each approved check comes back to the turn that asked for it, once, without repeating what it already read", async () => {
    const { db, id } = await arrived(true);
    const file = join(tmpdir(), `matter-session-${crypto.randomUUID()}.jsonl`);
    writeFileSync(file, "");
    const prompts: string[] = [];
    const changes = (all: string[]) => all.at(-1)!.split("changes since last decision:")[1];
    let action = "";
    const step = async (_db: RunnerDatabase, prompt: string) => { prompts.push(prompt); saveMatterSession(db, id, { session_file: file }); action = submit(db, id); };
    await turn(db, step);
    for (const result of ["RESULT-1", "RESULT-2", "RESULT-3"]) {
      expect((await runMatterSessions(db, { decide: step })).status).toBe("skipped");
      finish(db, action, result);
      await turn(db, step);
      expect(changes(prompts)).toContain(result);
      expect(changes(prompts)).not.toContain("waited_reply");
    }
    expect(prompts).toHaveLength(4);
    // 会话文件没了：新开的会话什么都不知道，还没了结的要从头说。
    rmSync(file);
    finish(db, action, "RESULT-4");
    await turn(db, async (_db, prompt) => { prompts.push(prompt); await quiet(db, id); });
    expect(changes(prompts)).toContain("RESULT-4");
    expect(changes(prompts)).toContain("waited_reply");
    expect(prompts.at(-1)).not.toContain("这件事有了新变化");
  });

  test.each([["in chat", ownerStops], ["on the matter page", (db: RunnerDatabase, id: number) => ownerApi(db, id, "dropped")]] as const)("after the owner stops it %s, more about the same thing is filed there; a different request is not", async (_name, stop) => {
    const { db, id } = await arrived(true);
    await stop(db, id);
    const more = say(db, "more", 60, "alice", `${TOPIC}还有这个录屏`);
    await triage(db, more, { conclusion: "direct_task", purpose: "看录屏" });
    expect(matterForEntity(db, "external_event", more.eventId)).toBe(id);
    expect(listInboxDecisions(db, more.inboxChatId)[0]).toMatchObject({ conclusion: "ignore" });
    await noTurn(db);
    const other = say(db, "other", 90, "alice", "支付回调的签名怎么验？");
    await triage(db, other, { conclusion: "direct_task", purpose: "查签名验证" });
    expect(matterForEntity(db, "external_event", other.eventId)).not.toBe(id);
    expect(pendingMatterEvents(db)).toHaveLength(1);
  });

  test("a stopped promise only absorbs the same person in the same chat, and not for ever", async () => {
    const { db, id } = await arrived(true);
    await ownerStops(db, id);
    const text = `${TOPIC}还有这个录屏`;
    const same = say(db, "s1", 60, "alice", text);
    const elsewhere = say(db, "s2", 61, "alice", text, "direct", "chat-b");
    const bob = say(db, "s3", 62, "bob", text);
    expect(matchStoppedQuery(db, same.inboxChatId, [same.eventId])).toBe(id);
    expect(matchStoppedQuery(db, elsewhere.inboxChatId, [elsewhere.eventId])).toBeNull();
    expect(matchStoppedQuery(db, bob.inboxChatId, [bob.eventId])).toBeNull();
    expect(matchStoppedQuery(db, same.inboxChatId, [same.eventId], new Date(Date.now() + 8 * 86_400_000))).toBeNull();
    await ownerApi(db, id, "open");
    expect(matchStoppedQuery(db, same.inboxChatId, [same.eventId])).toBeNull();
  });
});

test("closing inside a transaction that rolls back stops nothing", async () => {
  const db = await open();
  const id = asked(db);
  await turn(db, async (_db, _prompt, current) => {
    expect(() => db.transaction(() => { setMatterStatus(db, id, "dropped"); throw new Error("rolled back"); })()).toThrow("rolled back");
    await Promise.resolve();
    expect(current.signal!.aborted).toBe(false);
    expect(CLOSED).not.toContain(status(db, id));
    await quiet(db, id);
  });
  expect(activeMatterTurns(db).size).toBe(0);
  appendMatterEvent(db, { matterId: id, kind: "new_message", dedupeKey: "x", needsDecision: true });
  expect(pendingMatterEvents(db)).toHaveLength(1);
});
