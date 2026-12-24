import { expect, test } from "bun:test";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { EventBus } from "../events/bus.ts";
import { createDefaultRouter } from "../http/server.ts";
import { MOBILE_CONVERSATION_ID } from "../pi/brain/brainPromptSection.ts";
import { deliverAppContactMessage } from "../pi/contact/appContactDelivery.ts";
import { useDatabaseCleanup, useTestDatabase } from "../testing/harness.ts";
import { announceAppMessagesOn, catchUpAppMessages } from "./appMessageArrivals.ts";

const openTestDatabase = useTestDatabase();
const closeLater = useDatabaseCleanup();
/** 独立的 Agentic Worker：同一个库，另一条连接，没有中心的总线。 */
const otherConnection = async (db: RunnerDatabase) => closeLater(await openDatabase({ dbPath: db.path }));

const deliver = (db: RunnerDatabase, key: string) => deliverAppContactMessage(db, { idempotencyKey: key, text: `问你一句 ${key}`, summary: "问你一句", sourceKind: "pi_user_notice" });

/** 网页真正连的那条流：读到的是序列化之后的原文。 */
async function openStream(db: RunnerDatabase) {
  const router = createDefaultRouter({ database: db, bus: new EventBus() });
  const abort = new AbortController();
  const response = await router.handle(new Request("http://localhost/api/events", { signal: abort.signal }));
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let text = "";
  void (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }); } })().catch(() => {});
  return { close: () => abort.abort(), read: async () => { await Bun.sleep(20); return text.split("\n").filter((line) => line.startsWith("data: ")); } };
}
/** 前端测试 piChatRuntime.interaction.test.jsx 用的是同一行。 */
const LINE = 'data: {"type":"app.feed_changed","conversationId":"xuanwu-mobile"}';

test("a message the assistant sends on its own reaches the web event stream once, naming the shared conversation", async () => {
  const db = await openTestDatabase();
  const stream = await openStream(db);
  deliver(db, "one");
  expect(await stream.read()).toEqual([LINE]);
  deliver(db, "one");
  expect(await stream.read()).toEqual([LINE]);
  expect(JSON.parse(LINE.slice(6)).conversationId).toBe(MOBILE_CONVERSATION_ID);
  stream.close();
});

test("written inside a larger transaction: announced only after it commits, never when it rolls back", async () => {
  const db = await openTestDatabase();
  const stream = await openStream(db);
  expect(() => db.transaction(() => { deliver(db, "rolled back"); throw new Error("undo"); })()).toThrow("undo");
  expect(await stream.read()).toEqual([]);
  db.transaction(() => { deliver(db, "kept"); })();
  expect(await stream.read()).toEqual([LINE]);
  stream.close();
});

/** 不等心跳，直接看每一次检查发了几条。 */
async function watched() {
  const db = await openTestDatabase(), bus = new EventBus();
  let sent = 0;
  bus.observe((event) => { if (`data: ${JSON.stringify(event)}` === LINE) sent++; });
  announceAppMessagesOn(db, bus);
  return { db, other: await otherConnection(db), tick: () => { sent = 0; catchUpAppMessages(db); return sent; } };
}
const row = (db: RunnerDatabase, id: string, role = "xuanwu") => db.sqlite.run("insert or replace into app_messages values(?,?,?,?)", [id, role, "text", new Date().toISOString()]);
const REPLY = "0b8f7a52-3f0e-4d1c-9a51-0d2c7c1f2a11";

test("written by another process while a page stays connected: the page hears about it on the next heartbeat, once", async () => {
  const db = await openTestDatabase();
  const other = await otherConnection(db);
  const stream = await openStream(db);
  deliver(other, "from the worker");
  expect(await stream.read()).toEqual([]);
  await Bun.sleep(5_200);
  expect(await stream.read()).toEqual([LINE]);
  await Bun.sleep(5_200);
  expect(await stream.read()).toEqual([LINE]);
  stream.close();
}, 20_000);

test("the check speaks only when there is something new, and never repeats what this process already announced", async () => {
  const { db, other, tick } = await watched();
  expect(tick()).toBe(0);
  deliver(other, "a"); deliver(other, "b");
  expect([tick(), tick()]).toEqual([1, 0]);
  deliver(db, "own");
  expect(tick()).toBe(0);
  deliver(other, "a");
  expect(tick()).toBe(0);
});

test("ordinary chat turns are left to their own events, however often a reply is rewritten", async () => {
  const { other, tick } = await watched();
  deliver(other, "a");
  expect(tick()).toBe(1);
  row(other, `${REPLY}:0`, "user");
  for (let n = 0; n < 5; n++) { row(other, `${REPLY}:1`); expect(tick()).toBe(0); }
  for (let n = 0; n < 60; n++) row(other, `${crypto.randomUUID()}:1`);
  expect(tick()).toBe(0);
  deliver(other, "b");
  expect(tick()).toBe(1);
});

test("a message that takes over the place of a deleted one is still noticed", async () => {
  const { other, tick } = await watched();
  row(other, "run-note:1");
  expect(tick()).toBe(1);
  other.sqlite.run("delete from app_messages where id = 'run-note:1'");
  deliver(other, "same place");
  expect(other.sqlite.query("select max(rowid) as n from app_messages").get()).toEqual({ n: 1 });
  expect(tick()).toBe(1);
});

test("uncommitted work of the other process is not announced early, and a closed database does not break the stream", async () => {
  const { db, other, tick } = await watched();
  other.transaction(() => { deliver(other, "a"); expect(tick()).toBe(0); }).immediate();
  expect(tick()).toBe(1);
  db.close();
  expect(tick()).toBe(0);
});
