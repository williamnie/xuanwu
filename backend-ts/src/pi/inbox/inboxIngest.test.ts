import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { findInboxChat, getInboxChat, listInboxChats, setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { countInboxChatEvents, listInboxChatEvents } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson, setInboxPersonTier } from "../../db/repositories/inbox/inboxPeople.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { computeDueAt, ingestInboxEvent, type InboxIngestOptions } from "./inboxIngest.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const FAR_FUTURE = new Date("2030-01-01T00:00:00.000Z");

function at(minutes: number): string {
  return new Date(BASE + minutes * 60_000).toISOString();
}

function line(id: string, minutes: number, chat: Partial<SourceEventLine["chat"]> & { key: string }, sender: string, isSelf = false, extra: Partial<SourceEventLine> = {}): SourceEventLine {
  return {
    type: "event", id, occurred_at: at(minutes),
    chat: { type: "direct", label: chat.key, ...chat },
    thread_key: "", sender: { key: sender, name: sender }, is_self: isSelf,
    text: `message ${id}`, truncated: false, reply_target: { chat: chat.key }, hints: {}, url: null, ...extra
  };
}

async function withDb(run: (db: RunnerDatabase) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-inbox-ingest-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

const options = (extra: Partial<InboxIngestOptions> = {}): InboxIngestOptions =>
  ({ source: SOURCE, selfIds: [SELF], now: FAR_FUTURE, quietSec: 120, maxWaitSec: 600, ...extra });

test("two interleaved direct chats with self messages: chats, context and pending are counted correctly", async () => {
  await withDb((db) => {
    const alice = { key: "chat-alice" };
    const bob = { key: "chat-bob" };
    const lines = [
      line("e1", 0, alice, "u-alice"),
      line("e2", 1, bob, "u-bob"),
      line("e3", 2, alice, SELF, true),
      line("e4", 3, bob, "u-bob"),
      line("e5", 4, alice, "u-alice"),
      line("e6", 5, bob, SELF, true),
      line("e7", 6, alice, SELF, true)
    ];
    const results = lines.map((event) => ingestInboxEvent(db, event, options()));
    expect(results.every((result) => result.status === "stored")).toBe(true);

    const chats = listInboxChats(db, { source: SOURCE });
    expect(chats.map((chat) => chat.chat_key)).toEqual(["chat-alice", "chat-bob"]);
    const [aliceChat, bobChat] = chats;
    expect(listInboxChatEvents(db, aliceChat!.id).map((row) => [row.sender_key, row.is_self, row.inbox_status])).toEqual([
      ["u-alice", false, "pending"], [SELF, true, "context"], ["u-alice", false, "pending"], [SELF, true, "context"]
    ]);
    expect(countInboxChatEvents(db, bobChat!.id, "pending")).toBe(2);
    expect(countInboxChatEvents(db, bobChat!.id, "context")).toBe(1);

    // Self messages still push due_at; pending_since stays at the first pending message.
    expect(aliceChat!.state).toBe("collecting");
    expect(aliceChat!.pending_since).toBe(at(0));
    expect(aliceChat!.last_self_at).toBe(at(6));
    expect(aliceChat!.due_at).toBe(computeDueAt(at(6), at(0)));
    expect(aliceChat!.due_at).toBe(at(8));
    expect(bobChat!.due_at).toBe(at(7));
    expect(findInboxPerson(db, SOURCE, "u-alice")?.display_name).toBe("u-alice");
    expect(findInboxPerson(db, SOURCE, SELF)).toBeNull();
  });
});

test("max_wait caps due_at for a long conversation; quiet/max are parameters", async () => {
  await withDb((db) => {
    const chat = { key: "chat-long" };
    for (let minute = 0; minute <= 12; minute += 1) ingestInboxEvent(db, line(`l${minute}`, minute, chat, "u-carol"), options());
    expect(findInboxChat(db, SOURCE, "chat-long")!.due_at).toBe(at(10));
    ingestInboxEvent(db, line("l-custom", 0, { key: "chat-custom" }, "u-dave"), options({ quietSec: 30, maxWaitSec: 60 }));
    expect(findInboxChat(db, SOURCE, "chat-custom")!.due_at).toBe(new Date(BASE + 30_000).toISOString());
  });
});

test("only self messages never enter collecting", async () => {
  await withDb((db) => {
    const result = ingestInboxEvent(db, line("s1", 0, { key: "chat-self" }, SELF, true), options());
    expect(result.status).toBe("stored");
    const chat = findInboxChat(db, SOURCE, "chat-self")!;
    expect(chat.state).toBe("idle");
    expect(chat.due_at).toBe("");
    expect(chat.last_self_at).toBe(at(0));
  });
});

test("excluded is not stored; context_only stores as context and never enters collecting", async () => {
  await withDb((db) => {
    // Group defaults to context_only.
    const group = { key: "chat-group", type: "group" as const };
    const grouped = ingestInboxEvent(db, line("g1", 0, group, "u-erin"), options());
    expect(grouped.status === "stored" && grouped.inboxStatus).toBe("context");
    const groupChat = findInboxChat(db, SOURCE, "chat-group")!;
    expect(groupChat.state).toBe("idle");
    expect(groupChat.due_at).toBe("");

    // Chat override excluded.
    const noisy = { key: "chat-noisy" };
    ingestInboxEvent(db, line("n1", 0, noisy, "u-frank"), options());
    const noisyChat = findInboxChat(db, SOURCE, "chat-noisy")!;
    setInboxChatTier(db, noisyChat.id, "excluded");
    const dropped = ingestInboxEvent(db, line("n2", 1, noisy, "u-frank"), options());
    expect(dropped).toMatchObject({ status: "excluded", tier: { tier: "excluded", from: "chat" } });
    expect(listInboxChatEvents(db, noisyChat.id).map((row) => row.content)).toEqual(["message n1"]);
    const countN2 = db.sqlite.query<{ n: number }, []>("select count(*) as n from external_events where external_id='n2'").get()!.n;
    expect(countN2).toBe(0);

    // Person override excluded applies to their direct chat, including self replies in it.
    setInboxPersonTier(db, SOURCE, "u-grace", "excluded");
    expect(ingestInboxEvent(db, line("p1", 0, { key: "chat-grace" }, "u-grace"), options()).status).toBe("excluded");
    // Person override triage lifts a group message out of context_only, but only for that sender.
    setInboxPersonTier(db, SOURCE, "u-heidi", "triage");
    const lifted = ingestInboxEvent(db, line("g2", 1, group, "u-heidi"), options());
    expect(lifted).toMatchObject({ status: "stored", inboxStatus: "pending", tier: { from: "person" } });
    expect(getInboxChat(db, groupChat.id)!.state).toBe("collecting");
  });
});

test("person override for a direct chat applies to self messages via the counterpart", async () => {
  await withDb((db) => {
    const chat = { key: "chat-ivan" };
    ingestInboxEvent(db, line("i1", 0, chat, "u-ivan"), options());
    setInboxPersonTier(db, SOURCE, "u-ivan", "excluded");
    expect(ingestInboxEvent(db, line("i2", 1, chat, SELF, true), options()).status).toBe("excluded");
  });
});

test("plugin is_self=false is corrected to true when sender is a configured self id", async () => {
  await withDb((db) => {
    const result = ingestInboxEvent(db, line("c1", 0, { key: "chat-judy" }, SELF, false), options());
    expect(result).toMatchObject({ status: "stored", isSelf: true, selfCorrected: true, inboxStatus: "context" });
    const [row] = listInboxChatEvents(db, findInboxChat(db, SOURCE, "chat-judy")!.id);
    expect(row!.is_self).toBe(true);
    // The plugin's own value is kept in normalized_message for diagnostics.
    const stored = db.sqlite.query<{ normalized_message_json: string }, []>(
      "select normalized_message_json from external_events where external_id='c1'"
    ).get()!;
    expect(JSON.parse(stored.normalized_message_json)).toMatchObject({ plugin_is_self: false, is_self: true });
    // Without a matching self id, the plugin's false stays false.
    const other = ingestInboxEvent(db, line("c2", 1, { key: "chat-judy" }, "u-judy", false), options());
    expect(other).toMatchObject({ isSelf: false, selfCorrected: false, inboxStatus: "pending" });
  });
});

test("duplicate events are deduped and do not move chat state", async () => {
  await withDb((db) => {
    const chat = { key: "chat-dup" };
    const first = ingestInboxEvent(db, line("d1", 0, chat, "u-kim"), options());
    const before = findInboxChat(db, SOURCE, "chat-dup")!;
    const again = ingestInboxEvent(db, line("d1", 5, chat, "u-kim"), options());
    expect(again.status).toBe("duplicate");
    expect(first.status === "stored" && again.status === "duplicate" && again.eventId === first.eventId).toBe(true);
    expect(findInboxChat(db, SOURCE, "chat-dup")!.due_at).toBe(before.due_at);
    expect(listInboxChatEvents(db, before.id)).toHaveLength(1);
  });
});

test("threads are separate triage units; future plugin timestamps are clamped to now", async () => {
  await withDb((db) => {
    const now = new Date(BASE);
    ingestInboxEvent(db, line("t1", 0, { key: "chat-t" }, "u-leo", false, { thread_key: "th-1" }), options({ now }));
    ingestInboxEvent(db, line("t2", 30, { key: "chat-t" }, "u-leo", false, { thread_key: "" }), options({ now }));
    expect(listInboxChats(db).map((c) => c.thread_key)).toEqual(["th-1", ""]);
    expect(findInboxChat(db, SOURCE, "chat-t", "")!.last_event_at).toBe(at(0));
    expect(findInboxChat(db, SOURCE, "chat-t", "th-1")!.reply_target).toEqual({ chat: "chat-t" });
  });
});
