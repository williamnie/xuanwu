import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { findInboxChat, setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { inboxOwnLineAndSystemAccountsMigration } from "../../db/schema/109_inbox_own_line_and_system_accounts.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { resolveInboxTier } from "./inboxTier.ts";
import { isSystemAccountChat } from "./systemAccounts.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

// 系统号与单聊名字修正（personal-agent-experience 10.3）。全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "dingtalk";
const SELF = "self-open-id";
const NOW = new Date("2030-01-01T00:00:00.000Z");

function line(id: string, minute: number, sender: { key: string; name: string }, extra: Partial<SourceEventLine> = {}): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(Date.parse("2026-11-05T08:00:00.000Z") + minute * 60_000).toISOString(),
    chat: { key: "conv-1", type: "direct", label: sender.name }, thread_key: "", sender, is_self: false,
    text: `message ${id}`, truncated: false, reply_target: { chat: "direct", openDingtalkId: sender.key, conversationId: "conv-1" }, hints: {}, url: null, ...extra
  };
}

async function db() {
  return openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-system-accounts-")), "state") }).then(trackDatabase);
}

test("system accounts resolve to excluded on direct chats unless you set the chat or the person yourself", () => {
  expect(isSystemAccountChat("direct", "钉钉电话")).toBe(true);
  expect(isSystemAccountChat("group", "钉钉电话")).toBe(false);
  expect(isSystemAccountChat("direct", "孟浩", "AI听记助手")).toBe(true);
  expect(resolveInboxTier({ chatType: "direct", systemAccount: true })).toEqual({ tier: "excluded", from: "system_account" });
  expect(resolveInboxTier({ chatType: "direct", systemAccount: true, chatOverride: "triage" }).tier).toBe("triage");
  expect(resolveInboxTier({ chatType: "direct", systemAccount: true, personOverride: "context_only" }).tier).toBe("context_only");
});

test("a 钉钉电话 notice is not stored for triage", async () => {
  const database = await db();
  const result = ingestInboxEvent(database, line("call-1", 0, { key: "sys-1", name: "钉钉电话" }, { text: "最近通话：张三" }), { source: SOURCE, selfIds: [SELF], now: NOW });
  expect(result.status).toBe("excluded");
});

test("your own message that the plugin did not recognize never renames the chat or redirects replies to you", async () => {
  const database = await db();
  const peer = { key: "peer-1", name: "孟浩" };
  ingestInboxEvent(database, line("a", 0, peer), { source: SOURCE, selfIds: [SELF], now: NOW });
  const own = line("b", 1, { key: SELF, name: "Nie ZhiHai 聂志海" });
  const result = ingestInboxEvent(database, own, { source: SOURCE, selfIds: [SELF], now: NOW });
  expect(result).toMatchObject({ status: "stored", isSelf: true, selfCorrected: true });
  const chat = findInboxChat(database, SOURCE, "conv-1", "")!;
  expect(chat.label).toBe("孟浩");
  expect(chat.reply_target).toMatchObject({ openDingtalkId: "peer-1" });
});

test("the migration repairs chats already named after you and parks pending system notices", async () => {
  const database = await db();
  const peer = { key: "peer-1", name: "孟浩" };
  ingestInboxEvent(database, line("a", 0, peer), { source: SOURCE, selfIds: [SELF], now: NOW });
  ingestInboxEvent(database, line("b", 1, { key: SELF, name: "Nie ZhiHai 聂志海" }), { source: SOURCE, selfIds: [SELF], now: NOW });
  // 修复前的样子：会话名和回复目标被写成了本人。
  database.sqlite.run("update inbox_chats set label='Nie ZhiHai 聂志海', reply_target_json=? where chat_key='conv-1'", [JSON.stringify({ chat: "direct", openDingtalkId: SELF, conversationId: "conv-1" })]);
  // 旧插件放进来的钉钉电话通知，还排在分拣里。
  const call = line("call-1", 2, { key: "sys-1", name: "钉钉电话" }, { chat: { key: "conv-call", type: "direct", label: "钉钉电话" } });
  setInboxChatTier(database, findOrCreate(database, call), "triage");
  ingestInboxEvent(database, call, { source: SOURCE, selfIds: [SELF], now: NOW });
  setInboxChatTier(database, findInboxChat(database, SOURCE, "conv-call", "")!.id, null);

  database.sqlite.exec(inboxOwnLineAndSystemAccountsMigration.sql);
  const fixed = findInboxChat(database, SOURCE, "conv-1", "")!;
  expect(fixed.label).toBe("孟浩");
  expect(fixed.reply_target).toMatchObject({ openDingtalkId: "peer-1" });
  const pending = database.sqlite.query<{ n: number }, []>("select count(*) as n from external_events e join inbox_chats c on c.id=e.inbox_chat_id where c.chat_key='conv-call' and e.inbox_status='pending'").get();
  expect(pending?.n).toBe(0);
  expect(findInboxChat(database, SOURCE, "conv-call", "")!.state).toBe("idle");
});

function findOrCreate(database: Awaited<ReturnType<typeof db>>, event: SourceEventLine): number {
  database.sqlite.run("insert into inbox_chats (source, chat_key, thread_key, chat_type, label) values (?, ?, '', 'direct', ?) on conflict do nothing", [SOURCE, event.chat.key, event.chat.label]);
  return findInboxChat(database, SOURCE, event.chat.key, "")!.id;
}
