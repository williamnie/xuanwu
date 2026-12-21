import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { attachTriageMessages, matterCandidates } from "./matterTriage.ts";
import { createMatter, readMatterView } from "./matterStore.ts";
import { matchWaitingMatter } from "./matterWaiting.ts";

const open = useTestDatabase("matter-waiting-");

test("a cross-chat reply from the specific colleague wakes the correct waiting matter once", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "复查安卓支付日志", originKind: "owner_chat", status: "waiting_others" });
  db.sqlite.run("update matters set waiting_person_key = 'dingtalk:alice', waiting_topic = '复查安卓支付日志' where id = ?", [matter.id]);
  const now = new Date("2026-12-09T00:00:00Z");
  expect(matterCandidates(db, 42, (text) => text, { senderKeys: ["alice"], source: "dingtalk", now }).refs)
    .toEqual([{ ref: "m1", matter_id: matter.id }]);
  expect(matchWaitingMatter(db, "dingtalk", "bob", "安卓支付日志已查完")).toBeNull();
  expect(matchWaitingMatter(db, "dingtalk", "alice", "看到了")).toBeNull();
  expect(matchWaitingMatter(db, "dingtalk", "alice", "安卓支付日志已查完")).toBe(matter.id);
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, occurred_at)
    values (7, 'dingtalk', 'x7', 'x7', 'message', '安卓支付日志已查完', 42, 'alice', 0, ?)`, [now.toISOString()]);
  for (let replay = 0; replay < 2; replay++) attachTriageMessages(db, {
    matterId: matter.id, conclusion: "ignore", eventIds: [7],
    segment: [{ event_id: 7, sender_name: "Alice", text: "安卓支付日志已查完" }], now
  });
  const result = readMatterView(db, matter.id)!;
  expect(result.status).toBe("in_progress");
  expect(result.events.filter((event) => event.needs_decision).map((event) => event.kind)).toEqual(["waited_reply"]);
  expect(result.links).toContainEqual(expect.objectContaining({ entity_type: "external_event", entity_id: "7" }));
});

test("when triage already creates an issue (triage_issue), waking a waiting matter does not queue a pending waited_reply decision", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "等待新版设计稿", originKind: "commitment", status: "waiting_others" });
  db.sqlite.run("update matters set waiting_person_key = 'dingtalk:alice', waiting_topic = '新版设计稿' where id = ?", [matter.id]);
  const now = new Date("2026-12-21T06:13:34Z");
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, occurred_at)
    values (8687, 'dingtalk', 'x8687', 'x8687', 'message', '[文件] design-v2.zip', 231, 'alice', 0, ?)`, [now.toISOString()]);
  attachTriageMessages(db, {
    matterId: matter.id, conclusion: "triage_issue", eventIds: [8687],
    segment: [{ event_id: 8687, sender_name: "Alice", text: "[文件] design-v2.zip" }], now
  });
  const result = readMatterView(db, matter.id)!;
  expect(result.status).toBe("in_progress");
  expect(result.events.map((event) => event.kind)).toContain("waited_reply");
  expect(result.events.filter((event) => event.needs_decision)).toEqual([]);
});
