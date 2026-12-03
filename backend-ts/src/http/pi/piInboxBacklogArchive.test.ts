import { describe, expect, test } from "bun:test";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { autoTriageEnabled, initializeAutoTriage, setAutoTriageEnabled } from "../../pi/inbox/triageSettings.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { EventBus } from "../../events/bus.ts";
import { createDefaultRouter } from "../server.ts";

// 手动分拣切到自动：今天之前积压的消息只当历史，不再补分拣。全部为构造数据。
const SOURCE = "demo-im";
const SELF = "u-self";
const OLD = Date.parse("2026-10-31T09:00:00.000Z");
const openDatabase = useTestDatabase("xuanwu-inbox-backlog-");

function line(id: string, at: Date, text: string): SourceEventLine {
  return {
    type: "event", id, occurred_at: at.toISOString(), chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
    thread_key: "", sender: { key: "u-alice", name: "Alice" }, is_self: false, text,
    truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

async function setup() {
  const db = await openDatabase();
  const router = createDefaultRouter({ database: db, bus: new EventBus() });
  const ingest = (id: string, at: Date, text: string) => {
    const result = ingestInboxEvent(db, line(id, at, text), { source: SOURCE, selfIds: [SELF], now: at });
    if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
    return result;
  };
  const turnOff = () => setAutoTriageEnabled(db, false, new Date());
  const enable = async () => {
    const response = await router.handle(new Request("http://127.0.0.1:3008/api/pi/inbox/triage-settings", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    return await response.json();
  };
  const status = (id: number) => db.sqlite.query<{ s: string }, [number]>("select inbox_status as s from external_events where id=?").get(id)?.s;
  return { db, ingest, enable, turnOff, status };
}

describe("switching manual triage to automatic", () => {
  test("older backlog becomes context, today's messages stay pending and wait from their own time", async () => {
    const f = await setup();
    f.turnOff();
    const old = f.ingest("a1", new Date(OLD), "周五前能给反馈吗？");
    const today = new Date();
    const fresh = f.ingest("a2", today, "今天能看下吗");
    expect(await f.enable()).toEqual({ enabled: true, archived_chats: 1 });
    expect(f.status(old.eventId)).toBe("context");
    expect(f.status(fresh.eventId)).toBe("pending");
    expect(getInboxChat(f.db, old.inboxChatId)).toMatchObject({ state: "collecting", pending_since: today.toISOString() });
    // 已经开着时再开一次不重复归档。
    expect(await f.enable()).toEqual({ enabled: true });
  });

  test("a chat with nothing from today goes back to idle; a chat the user queued by hand is left alone", async () => {
    const f = await setup();
    f.turnOff();
    const old = f.ingest("a1", new Date(OLD), "在吗");
    expect(await f.enable()).toEqual({ enabled: true, archived_chats: 1 });
    expect(getInboxChat(f.db, old.inboxChatId)).toMatchObject({ state: "idle", due_at: "", pending_since: "" });

    const g = await setup();
    g.turnOff();
    const queued = g.ingest("a1", new Date(OLD), "在吗");
    g.db.sqlite.run("update inbox_chats set manual_queued=1 where id=?", [queued.inboxChatId]);
    expect(await g.enable()).toEqual({ enabled: true, archived_chats: 0 });
    expect(g.status(queued.eventId)).toBe("pending");
  });
});

describe("automatic triage default on startup", () => {
  test("a database that never chose is turned on once, without triaging its old backlog", async () => {
    const f = await setup();
    const old = f.ingest("a1", new Date(OLD), "在吗");
    const fresh = f.ingest("a2", new Date(), "今天能看下吗");
    initializeAutoTriage(f.db);
    expect(autoTriageEnabled(f.db)).toBe(true);
    expect(f.status(old.eventId)).toBe("context");
    expect(f.status(fresh.eventId)).toBe("pending");
    // 之后重启不再归档：停机期间没分拣完的照常继续。
    const later = f.ingest("a3", new Date(OLD + 1000), "补拉到的旧消息");
    initializeAutoTriage(f.db);
    expect(f.status(later.eventId)).toBe("pending");
  });

  test("a user who turned it off stays off", async () => {
    const f = await setup();
    f.turnOff();
    const old = f.ingest("a1", new Date(OLD), "在吗");
    initializeAutoTriage(f.db);
    expect(autoTriageEnabled(f.db)).toBe(false);
    expect(f.status(old.eventId)).toBe("pending");
  });
});
