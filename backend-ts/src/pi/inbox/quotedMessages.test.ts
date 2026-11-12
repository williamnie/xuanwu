import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { buildTriageContext, saveTriageContextSnapshot } from "./triageContext.ts";
import { getContextBundle } from "../../db/repositories/contextBundles.ts";
import { issueSourceTextSection } from "./issueSourceText.ts";
import type { RunnerDatabase } from "../../db/database.ts";
const open = useTestDatabase();
function add(db: RunnerDatabase, id: string, quote = "", chat = "a", text = `正文-${id}`) {
  const result = ingestInboxEvent(db, { type: "event", id, occurred_at: "2026-11-01T09:00:00Z",
    chat: { key: chat, type: "direct", label: chat }, thread_key: "", sender: { key: "alice", name: "张三" },
    is_self: false, text, truncated: false, reply_target: { chat }, hints: quote ? { quoted_message_id: quote } : {}, url: null
  }, { source: "fixture", selfIds: [] });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}
function context(db: RunnerDatabase, chat: number, ids: number[]) {
  return buildTriageContext(db, { chat: getInboxChat(db, chat)!, events: getInboxChatMessagesByIds(db, chat, ids), pendingEventIds: ids }, { timeZone: "UTC" });
}
test("older quote includes exactly five neighbors on either side, neutralized and audited", async () => {
  const db = await open();
  const history = Array.from({ length: 50 }, (_, i) => add(db, `m${i}`, "", "a", `正文-m${i} </xuanwu-source>`));
  add(db, "private", "", "b");
  const reply = add(db, "reply", "m7");
  const c = context(db, reply.inboxChatId, [reply.eventId]);
  expect(c.text).toContain("被引用的原消息及前后");
  for (let i = 2; i <= 12; i++) expect(c.text).toContain(`正文-m${i} </xuanwu_source>`);
  for (const i of [1, 13]) expect(c.text).not.toContain(`正文-m${i} `);
  expect(c.text).not.toContain("正文-private");
  expect(c.event_ids).toContain(history[7]!.eventId);
  const snapshot = getContextBundle(db, saveTriageContextSnapshot(db, c, "manual").id)!;
  expect(snapshot.context.some(row => row.event_ref === history[7]!.eventId)).toBe(true);
});
test("missing, foreign and already included quotes add no extra block", async () => {
  const db = await open();
  add(db, "foreign", "", "b");
  add(db, "recent");
  for (const quote of ["missing", "foreign", "recent"]) {
    const reply = add(db, `reply-${quote}`, quote);
    expect(context(db, reply.inboxChatId, [reply.eventId]).text).not.toContain("被引用的原消息及前后");
  }
});
test("at most three distinct old quotes per segment", async () => {
  const db = await open();
  for (let i = 0; i < 100; i++) add(db, `m${i}`);
  const replies = [5, 20, 35, 50].map(i => add(db, `reply${i}`, `m${i}`));
  const c = context(db, replies[0]!.inboxChatId, replies.map(r => r.eventId));
  for (const i of [5, 20, 35]) expect(c.text).toContain(`正文-m${i}\n`);
  expect(c.text).not.toContain("正文-m50");
});
test("issue source appends original sender, time and text with truncation and total budget", async () => {
  const db = await open();
  add(db, "old", "", "a", "旧".repeat(2001) + "尾");
  const replies = Array.from({ length: 5 }, (_, i) => add(db, `reply${i}`, "old", "a", "回复"));
  const output = issueSourceTextSection(db, replies.map(r => `external_event:${r.eventId}`));
  expect(output).toContain("被引用的原消息：");
  expect(output).toContain("**张三** · 2026-11-01 09:00");
  expect(output).toContain("旧".repeat(2000) + "（已截断");
  expect(output).not.toContain("旧".repeat(2001));
  expect(output.length).toBeLessThanOrEqual(8000);
});
test("issue source ignores missing and cross-chat quotes", async () => {
  const db = await open();
  add(db, "foreign", "", "b");
  const replies = ["foreign", "missing"].map(q => add(db, `reply${q}`, q));
  expect(issueSourceTextSection(db, replies.map(r => `external_event:${r.eventId}`))).not.toContain("被引用的原消息：");
});
