// R5.4：分拣接入审议，按开关 off / shadow / on 的行为。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisionsByRun } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { listBrainEvents } from "./brainLedger.ts";
import { INBOX_REVIEW_PREFERENCE_KEY } from "./brainSettings.ts";
import type { InboxDeliberate, InboxVerdict } from "./inboxDeliberation.ts";

const setup = autonomyFixture("xuanwu-inbox-review-");
const now = new Date("2026-11-10T02:00:00Z");

async function triage(f: AutonomyFixture, mode: string | null, deliberate?: InboxDeliberate) {
  if (mode) f.db.sqlite.run("insert into app_preferences (key, value, updated_at) values (?, ?, ?)", [INBOX_REVIEW_PREFERENCE_KEY, mode, now.toISOString()]);
  const event = ingestInboxEvent(f.db, {
    type: "event", id: `review-${crypto.randomUUID()}`, occurred_at: now.toISOString(),
    chat: { key: "review-chat", type: "direct", label: "测试会话" }, thread_key: "",
    sender: { key: "u-dave", name: "测试联系人" }, is_self: false, text: "导出按钮又没反应了，帮忙看下",
    truncated: false, reply_target: {}, hints: {}, url: ""
  }, { source: "test-im", selfIds: [], now });
  if (event.status !== "stored") throw new Error(event.status);
  const output = { summary: "导出坏了", decisions: [{
    event_refs: [`e${event.eventId}`], conclusion: "triage_issue", reason: "bug", risk: "low", confidence: 0.8,
    issue: { title: "导出按钮没反应", body: "用户反馈导出无响应", project_id: "demo-project", project_confidence: 0.9 }
  }] };
  const result = await runInboxTriage(f.db, buildTriageJob(f.db, getInboxChat(f.db, event.inboxChatId)!, now), new AbortController().signal,
    { model: async () => ({ output: JSON.stringify(output) }), deliberate });
  expect(result.status).toBe("applied");
  const decisions = listInboxDecisionsByRun(f.db, result.runId!);
  return { decisions, notes: JSON.parse(getInboxTriageRun(f.db, result.runId!)!.output_json).notes as string[] };
}

function fake(verdict: InboxVerdict | Error) {
  const calls: unknown[] = [];
  const deliberate: InboxDeliberate = async (_db, input) => { calls.push(input); if (verdict instanceof Error) throw verdict; return verdict; };
  return { calls, deliberate };
}

test("开关 off（默认）：一次都不调，提案照常产生", async () => {
  const f = await setup();
  const { calls, deliberate } = fake({ verdict: "drop", reason: "x" });
  const { decisions } = await triage(f, null, deliberate);
  expect(calls).toHaveLength(0);
  expect(decisions.map((item) => [item.conclusion, Boolean(item.proposal_id)])).toEqual([["triage_issue", true]]);
  expect(listBrainEvents(f.db, { origin: "inbox_review" })).toEqual([]);
});

test("开关 shadow：调审议、记账本和 notes，但提案和 off 时一样", async () => {
  const f = await setup();
  const { calls, deliberate } = fake({ verdict: "drop", reason: "只是抱怨" });
  const { decisions, notes } = await triage(f, "shadow", deliberate);
  expect(calls).toHaveLength(1);
  expect((calls[0] as { segmentText: string }).segmentText).toContain("导出按钮又没反应了");
  expect(decisions.map((item) => [item.conclusion, Boolean(item.proposal_id)])).toEqual([["triage_issue", true]]);
  expect(notes).toContain("decision 0: brain_review_drop: 只是抱怨 (shadow)");
  expect(listBrainEvents(f.db, { origin: "inbox_review" }).map((event) => event.detail))
    .toEqual([{ mode: "shadow", verdict: "drop", failed: false, changed: true }]);
});

test("开关 on 且已有任务在跟：不出提案，结论是 ignore", async () => {
  const f = await setup();
  const existing = createIssue(f.db, { project_id: "demo-project", title: "导出按钮没反应", status: "todo" });
  const { deliberate } = fake({ verdict: "already_tracked", reason: "已有", existing_ref: `issue:${existing.id}` });
  const { decisions } = await triage(f, "on", deliberate);
  expect(decisions.map((item) => [item.conclusion, item.reason, item.proposal_id])).toEqual([["ignore", `brain_already_tracked: issue:${existing.id}`, ""]]);
});

test("开关 on 但审议抛错：提案照常产生", async () => {
  const f = await setup();
  const { deliberate } = fake(new Error("模型超时"));
  const { decisions, notes } = await triage(f, "on", deliberate);
  expect(decisions.map((item) => [item.conclusion, Boolean(item.proposal_id)])).toEqual([["triage_issue", true]]);
  expect(notes.some((note) => note.startsWith("decision 0: brain_review_failed: 模型超时"))).toBe(true);
});
