import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { entrustDirectTask, isDirectTaskReadOnly, runEntrustedDirectTask } from "./directTask.ts";
import { pendingMatterEvents, readMatterView } from "./matterStore.ts";

const open = useTestDatabase("direct-task-");
const now = new Date("2026-12-09T01:00:00Z");

test("read-only rule admits inspection and rejects changes", () => {
  expect(isDirectTaskReadOnly("查一下 51 的状态")).toBe(true);
  expect(isDirectTaskReadOnly("核对部署状态")).toBe(true);
  expect(isDirectTaskReadOnly("查一下后修复并部署")).toBe(false);
  expect(isDirectTaskReadOnly("帮忙处理一下")).toBe(false);
});

test("entrusted query uses a read-only background turn and records an evidence-backed result", async () => {
  const db = await open();
  db.sqlite.run(`insert into external_events (id,source,external_id,dedupe_key,event_type,content,inbox_chat_id,sender_key,is_self,occurred_at)
    values(19,'demo','e19','e19','message','查一下 51 的状态',7,'alice',0,?)`, [now.toISOString()]);
  const id = entrustDirectTask(db, { title: "查任务 51", source: "demo", chatId: 7, projectId: "", eventIds: [19], now });
  const event = pendingMatterEvents(db)[0]!;
  const outcome = await runEntrustedDirectTask(db, event, now, async (_db, input) => {
    expect(input.readOnly).toBe(true);
    return { text: '{"status":"done","summary":"任务已完成","evidence_refs":["issue:51"]}', toolEvidence: ["issue:51 status:done"] };
  });
  expect(outcome).toBe("decided");
  const view = readMatterView(db, id)!;
  expect(view.status).toBe("done");
  expect(view.events).toContainEqual(expect.objectContaining({ kind: "delivered" }));
  expect(getActionProposal(db, `direct-task-followup:${event.id}`)).toBeNull();
});

test("unverified output produces a single proposal and leaves the decision to the owner", async () => {
  const db = await open();
  db.sqlite.run(`insert into external_events (id,source,external_id,dedupe_key,event_type,content,inbox_chat_id,sender_key,is_self,occurred_at)
    values(20,'demo','e20','e20','message','核对支付任务状态',7,'alice',0,?)`, [now.toISOString()]);
  const id = entrustDirectTask(db, { title: "核对状态", source: "demo", chatId: 7, projectId: "", eventIds: [20], now });
  const event = pendingMatterEvents(db)[0]!;
  const turn = async () => ({ text: '{"status":"done","summary":"还需查日志","evidence_refs":["invented:99"]}', toolEvidence: [] });
  expect(await runEntrustedDirectTask(db, event, now, turn)).toBe("fallback");
  expect(await runEntrustedDirectTask(db, event, now, turn)).toBeNull();
  expect(readMatterView(db, id)?.status).toBe("waiting_user");
  expect(getActionProposal(db, `direct-task-followup:${event.id}`)).toMatchObject({
    status: "proposed", actions: [{ type: "issue.create", requires_approval: true }]
  });
  expect(db.sqlite.query("select id from issues").all()).toEqual([]);
});

test("the real replay scorer treats direct_task as action on negative examples", async () => {
  const { scoreTriageOutput } = await import("../evals/triageEvalScore.ts");
  const result = scoreTriageOutput({ id: "negative", run_id: 1, event_ids: [20], kinds: ["none"], why: "notification" }, {
    summary: "", decisions: [{ event_refs: ["e20"], conclusion: "direct_task", reason: "check", purpose: "核对日志", confidence: 0.9, risk: "low" }]
  });
  expect(result).toMatchObject({ ok: false, kind: "act", false_act: true });
});
