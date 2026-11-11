import { expect, spyOn, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { BRAIN_EVENT_TITLE_MAX, listBrainEvents, recordBrainEvent } from "./brainLedger.ts";
import { recordAcceptanceLedger, recordAutonomyLedger, recordOwnerDecisionLedger, recordRecoveryLedger, recordReminderLedger } from "./brainLedgerHooks.ts";

const openDatabase = useTestDatabase("xuanwu-brain-ledger-");

test("写一行能按时间倒序读回，标题截断并脱敏，detail 过长只留标记", async () => {
  const db = await openDatabase();
  recordBrainEvent(db, { origin: "brief", kind: "brief_generated", title: "早报已生成", now: new Date("2026-11-10T00:00:00Z") });
  recordBrainEvent(db, {
    origin: "inbox_triage", kind: "proposal_created", subjectRef: "proposal:p1", importance: "needs_owner",
    title: `回复草稿：密码是 password=hunter2 ${"很长".repeat(80)}`, detail: { blob: "x".repeat(3000) },
    now: new Date("2026-11-10T01:00:00Z")
  });
  const [latest, older] = listBrainEvents(db);
  expect(older).toMatchObject({ origin: "brief", kind: "brief_generated", importance: "info", detail: {} });
  expect(latest).toMatchObject({ origin: "inbox_triage", subject_ref: "proposal:p1", importance: "needs_owner", detail: { truncated: true } });
  expect(Array.from(latest!.title)).toHaveLength(BRAIN_EVENT_TITLE_MAX);
  expect(latest!.title).not.toContain("hunter2");
  expect(listBrainEvents(db, { sinceTime: new Date("2026-11-10T00:30:00Z") }).map((event) => event.kind)).toEqual(["proposal_created"]);
  expect(listBrainEvents(db, { importance: ["needs_owner"], limit: 500 })).toHaveLength(1);
  expect(listBrainEvents(db, { origin: "brief" })).toHaveLength(1);
});

test("表不存在时写入只告警，不抛错", async () => {
  const db = await openDatabase();
  db.sqlite.run("drop table pi_brain_events");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(() => recordBrainEvent(db, { origin: "memory", kind: "memory_written", title: "x" })).not.toThrow();
    expect(warn).toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

test("放权结果：自动成功、等确认、自动失败、按规则驳回各记一类；只问用户的不记", async () => {
  const db = await openDatabase();
  for (const result of [
    { proposal_id: "a", status: "auto_executed" }, { proposal_id: "b", status: "auto_pending_gate" },
    { proposal_id: "c", status: "asked", decision: { result: "auto" } }, { proposal_id: "d", status: "denied" },
    { proposal_id: "e", status: "asked", decision: { result: "ask" } }, { proposal_id: "f", status: "skipped" }
  ]) recordAutonomyLedger(db, result);
  expect(listBrainEvents(db).reverse().map((event) => [event.subject_ref, event.kind, event.importance])).toEqual([
    ["proposal:a", "auto_executed", "notice"], ["proposal:b", "auto_pending_gate", "needs_owner"],
    ["proposal:c", "auto_failed", "needs_owner"], ["proposal:d", "auto_denied", "info"]
  ]);
});

test("恢复、验收、提醒、用户处理卡片各写一行，重要程度按结论定", async () => {
  const db = await openDatabase();
  recordRecoveryLedger(db, 12, "demo", "retry_issue", true);
  recordRecoveryLedger(db, 13, "demo", "needs_user", false);
  recordAcceptanceLedger(db, 12, "demo", "accept");
  recordAcceptanceLedger(db, 14, "demo", "");
  recordReminderLedger(db, { id: "r1", title: "三点开会", project_id: "" });
  recordOwnerDecisionLedger(db, { subjectRef: "proposal:p1", decision: "request_changes", title: "回张三", channel: "mobile" });
  recordOwnerDecisionLedger(db, { subjectRef: "proposal:p2", decision: "unknown", title: "x", channel: "web" });
  expect(listBrainEvents(db).reverse().map((event) => [event.origin, event.subject_ref, event.importance, event.title])).toEqual([
    ["supervisor_recovery", "issue:12", "info", "任务 #12 恢复决策：retry_issue"],
    ["supervisor_recovery", "issue:13", "needs_owner", "任务 #13 恢复决策：needs_user（模型输出无效，按兜底）"],
    ["acceptance", "issue:12", "notice", "任务 #12 验收：accept"],
    ["acceptance", "issue:14", "needs_owner", "任务 #14 验收：输出无效"],
    ["reminder", "reminder:r1", "notice", "提醒：三点开会"],
    ["owner_decision", "proposal:p1", "info", "用户修改：回张三"]
  ]);
});
