import { expect, test } from "bun:test";
import { useTestDatabase, insertProject, insertIssue } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { recordAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import type { TriageModel, TriageModelRequest } from "../inbox/triageRunner.ts";
import { runOwnSessionSummariesOnce } from "./ownSessionSummaries.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { ownSessionDoneCard, respondOwnSessionDone } from "./ownSessionDone.ts";

// 全部为构造数据。
const database = useTestDatabase("own-session-done-");
const T0 = Date.parse("2026-11-20T08:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

function turn(db: RunnerDatabase, minute: number, said: string, reply: string) {
  const base = { agent: "codex", session_id: "s1", cwd: "/repo/movo-website", machine: "mini" } as const;
  recordAgentSessionReport(db, "session-hook:local:test", { ...base, event: "prompt", text: said, at: at(minute) }, new Date(at(minute)));
  recordAgentSessionReport(db, "session-hook:local:test", { ...base, event: "stop", text: reply, turn_id: `t${minute}`, at: at(minute + 1) }, new Date(at(minute + 1)));
}

function summaryModel(covers: { ref: string; note: string }[]) {
  const calls: TriageModelRequest[] = [];
  const model: TriageModel = async request => {
    calls.push(request);
    return { output: { headline: "部署 AI Filter Remover 到 Dev", summary: "已部署 Dev 并通知孟浩", status: "done", people: ["孟浩"], covers } };
  };
  return { calls, model };
}

function waitingIssue(db: RunnerDatabase, status = "triage") {
  insertProject(db);
  return insertIssue(db, { title: "将 AI Filter Remover 更新部署到 Dev", status, source_turn_id: "inbox_chat:1",
    source_excerpt: `proposal:x\n${sourceEvent(db)}`, created_at: at(-30), updated_at: at(-30) });
}

/** 一条真实入库的来源消息，issue / 提案通过 external_event:N 引用它。 */
function sourceEvent(db: RunnerDatabase): string {
  const result = ingestInboxEvent(db, {
    type: "event", id: `m${Math.random()}`, occurred_at: at(-31), chat: { key: "chat-meng", type: "direct", label: "孟浩" },
    thread_key: "", sender: { key: "u-meng", name: "孟浩" }, is_self: false, text: "AI Filter Remover 麻烦部署到 Dev", truncated: false,
    reply_target: {}, hints: {}, url: null
  }, { source: "dingtalk", selfIds: ["u-self"], now: new Date(at(-31)) });
  if (result.status !== "stored") throw new Error(result.status);
  return `external_event:${result.eventId}`;
}

const doneItems = (db: RunnerDatabase) => readInboxPersonalItems(db).filter(row => row.inbox?.kind === "own_session_done");

test("a summary that covers an unstarted triage issue asks whether to close it", async () => {
  const db = await database();
  const issueId = waitingIssue(db);
  turn(db, 0, "把 AI Filter Remover 部署到 Dev", "AI Filter Remover 已部署到 Dev，并通知了孟浩");
  const { calls, model } = summaryModel([{ ref: "w1", note: "你已经在这个会话里把它部署到 Dev 了" }]);
  const result = await runOwnSessionSummariesOnce(db, { now: new Date(at(25)), model });
  expect(result.done_cards).toBe(1);
  expect(calls[0]!.userPrompt).toContain("将 AI Filter Remover 更新部署到 Dev");
  const [item] = doneItems(db);
  expect(item?.inbox).toMatchObject({ title: "孟浩：将 AI Filter Remover 更新部署到 Dev", target_kind: "issue" });
  expect(String(item?.inbox?.summary)).toContain("这个任务我关掉吧？");
  const id = Number(item!.inbox!.attention_item_id);
  expect(ownSessionDoneCard(db, id)).toMatchObject({ primary: { label: "关掉" }, secondary: [{ label: "留着" }] });
  const cancelled: number[] = [];
  expect(await respondOwnSessionDone(db, { cancelIssue: async issue => { cancelled.push(issue); } }, id, true, "user:test", new Date(at(30))))
    .toEqual({ id, closed: true });
  expect(cancelled).toEqual([issueId]);
  expect(getAttentionInboxItem(db, id)!.status).toBe("actioned");
});

test("covering a pending proposal rejects it as handled in your own session", async () => {
  const db = await database();
  const proposal = createActionProposal(db, {
    id: "p-deploy", origin: "inbox", skill_run_id: "inbox_triage_run:1", source_item_ids: ["inbox_chat:1"],
    summary: "把 AI Filter Remover 部署到 Dev", evidence_refs: [sourceEvent(db)], status: "proposed",
    actions: [{ type: "message.reply_draft", payload: { draft: "好的" }, requires_approval: true }]
  }, new Date(at(-10)));
  turn(db, 0, "把 AI Filter Remover 部署到 Dev", "已部署 Dev");
  await runOwnSessionSummariesOnce(db, { now: new Date(at(25)), model: summaryModel([{ ref: "w1", note: "已部署" }]).model });
  const id = Number(doneItems(db)[0]!.inbox!.attention_item_id);
  await respondOwnSessionDone(db, { cancelIssue: async () => { throw new Error("not an issue"); } }, id, true, "user:test", new Date(at(30)));
  expect(getActionProposal(db, proposal.id)).toMatchObject({ status: "rejected" });
});

test("keeping it suppresses the same question from the same session", async () => {
  const db = await database();
  waitingIssue(db);
  turn(db, 0, "把 AI Filter Remover 部署到 Dev", "已部署 Dev");
  await runOwnSessionSummariesOnce(db, { now: new Date(at(25)), model: summaryModel([{ ref: "w1", note: "已部署" }]).model });
  const id = Number(doneItems(db)[0]!.inbox!.attention_item_id);
  await respondOwnSessionDone(db, { cancelIssue: async () => {} }, id, false, "user:test", new Date(at(30)));
  expect(getAttentionInboxItem(db, id)!.status).toBe("ignored");
  turn(db, 40, "AI Filter Remover 的 Dev 再检查一遍", "Dev 正常");
  const again = await runOwnSessionSummariesOnce(db, { now: new Date(at(65)), model: summaryModel([{ ref: "w1", note: "已部署" }]).model });
  expect(again.done_cards).toBe(0);
});

test("started issues and unrelated items are not offered; unknown refs are ignored", async () => {
  const db = await database();
  waitingIssue(db, "in_progress");
  turn(db, 0, "把 AI Filter Remover 部署到 Dev", "已部署 Dev");
  const { calls, model } = summaryModel([{ ref: "w1", note: "x" }, { ref: "w7", note: "y" }]);
  const result = await runOwnSessionSummariesOnce(db, { now: new Date(at(25)), model });
  expect(result.done_cards).toBe(0);
  expect(calls[0]!.userPrompt).not.toContain("将 AI Filter Remover 更新部署到 Dev");
});
