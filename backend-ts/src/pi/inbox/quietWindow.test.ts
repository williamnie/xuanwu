import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { createInboxScheduler, type InboxTriageJob } from "./inboxScheduler.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

const track = useDatabaseCleanup();
const base = Date.parse("2026-11-01T00:00:00Z");
const at = (sec: number) => new Date(base + sec * 1000);
type Window = { quietSec?: number; maxWaitSec?: number };
async function fixture(run: (db: RunnerDatabase) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "inbox-fast-window-"));
  const db = track(await openDatabase({ stateDir: root }));
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}
function add(db: RunnerDatabase, sec: number, type: "direct" | "group", mention = false, options: Window = {}) {
  const event: SourceEventLine = {
    type: "event", id: String(sec), occurred_at: at(sec).toISOString(),
    chat: { key: "chat", type, label: "chat" }, thread_key: "",
    sender: { key: "alice", name: "Alice" }, is_self: false, text: "hello",
    truncated: false, reply_target: {}, hints: { mentions_self: mention }, url: null
  };
  const result = ingestInboxEvent(db, event, {
    source: "test", now: at(sec), pluginDefaultTiers: { group: "triage" }, ...options
  });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}
function apply(db: RunnerDatabase, job: InboxTriageJob) {
  for (const id of job.pendingEventIds) db.sqlite.run("update external_events set inbox_status='covered' where id=?", [id]);
}

for (const [name, type, mention, quiet, maxWait] of [
  ["direct", "direct", false, 90, 240],
  ["group mention", "group", true, 90, 240],
  ["ordinary group", "group", false, 120, 600]
] as const) {
  for (const continuous of [false, true]) test(`${name}: ${continuous ? "max wait" : "quiet window"}`, () => fixture(async (db) => {
    let sec = 0;
    const jobs: InboxTriageJob[] = [];
    const scheduler = createInboxScheduler(db, { now: () => at(sec), triage: async (job) => {
      jobs.push(job); apply(db, job); return { status: "applied" };
    } });
    const first = add(db, 0, type, mention);
    if (continuous) {
      for (sec = 30; sec < maxWait; sec += 30) {
        add(db, sec, type);
        expect(scheduler.tick()).toBe(0);
      }
    } else {
      sec = 10; add(db, sec, type);
    }
    const due = continuous ? maxWait : 10 + quiet;
    expect(getInboxChat(db, first.inboxChatId)!.due_at).toBe(at(due).toISOString());
    sec = due - 1; expect(scheduler.tick()).toBe(0);
    sec = due; expect(scheduler.tick()).toBe(1);
    await scheduler.idle();
    expect(jobs[0]!.trigger).toBe(continuous ? "max_wait" : "quiet_window");
  }));
}

for (const options of [{ quietSec: 20 }, { quietSec: 120, maxWaitSec: 600 }, { quietSec: 0, maxWaitSec: 0 }]) {
  test(`explicit overrides ${JSON.stringify(options)}`, () => fixture(async (db) => {
    let sec = 0;
    const first = add(db, 0, "direct", false, options);
    const scheduler = createInboxScheduler(db, { ...options, now: () => at(sec), triage: async (job) => {
      expect(job.trigger).toBe("quiet_window");
      apply(db, job);
      add(db, sec + 1, "direct", false, options);
      return { status: "applied" };
    } });
    sec = options.quietSec;
    expect(scheduler.tick()).toBe(1); await scheduler.idle();
    // finishApplied clamps future event time to the virtual clock for pending_since.
    const due = Math.min(sec + 1 + options.quietSec, sec + (options.maxWaitSec ?? 120));
    expect(getInboxChat(db, first.inboxChatId)!.due_at).toBe(at(due).toISOString());
  }));
}

for (const remainingMention of [false, true]) {
  test(`finishApplied reselects window from remaining pending: mention=${remainingMention}`, () => fixture(async (db) => {
    let sec = 0;
    const first = add(db, 0, "group", !remainingMention);
    const scheduler = createInboxScheduler(db, { now: () => at(sec), triage: async (job) => {
      sec += 1;
      add(db, sec, "group", remainingMention);
      apply(db, job);
      return { status: "applied" };
    } });
    sec = remainingMention ? 120 : 90;
    expect(scheduler.tick()).toBe(1); await scheduler.idle();
    expect(getInboxChat(db, first.inboxChatId)!.due_at).toBe(at(sec + (remainingMention ? 90 : 120)).toISOString());
  }));
}
