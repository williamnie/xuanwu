import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getInboxChat, setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { setInboxPersonTier } from "../../db/repositories/inbox/inboxPeople.ts";
import { listInboxChatEvents } from "../../db/repositories/inbox/inboxEvents.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent, type InboxIngestOptions } from "./inboxIngest.ts";
import { createInboxScheduler, type InboxTriageJob } from "./inboxScheduler.ts";
import { buildTriageContext } from "./triageContext.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

const track = useDatabaseCleanup();
const now = new Date("2026-11-01T10:00:00.000Z");
const options: InboxIngestOptions = { source: "mention-test", selfIds: ["self"], now };
function line(id: string, mentions = false, sender = "other", sec = 0): SourceEventLine {
  return { type: "event", id, occurred_at: new Date(now.getTime() - 600_000 + sec * 1000).toISOString(),
    chat: { key: "group", type: "group", label: "Group" }, thread_key: "",
    sender: { key: sender, name: sender }, is_self: false, text: `text ${id}`,
    truncated: false, reply_target: {}, hints: { mentions_self: mentions }, url: null };
}
async function withDb(run: (db: RunnerDatabase) => void | Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "inbox-mentions-"));
  const db = track(await openDatabase({ stateDir: root }));
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}
function stored(db: RunnerDatabase, event: SourceEventLine, extra: Partial<InboxIngestOptions> = {}) {
  const result = ingestInboxEvent(db, event, { ...options, ...extra });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}
function normalized(db: RunnerDatabase, id: number) {
  const row = db.sqlite.query<{ normalized_message_json: string }, [number]>(
    "select normalized_message_json from external_events where id=?").get(id)!;
  return JSON.parse(row.normalized_message_json);
}

test("context_only mentions enter pending while ordinary group messages stay context", () => withDb(db => {
  const plain = stored(db, line("plain"));
  const mention = stored(db, line("mention", true, "other", 1));
  expect(plain.inboxStatus).toBe("context");
  expect(mention.inboxStatus).toBe("pending");
  expect(getInboxChat(db, mention.inboxChatId)).toMatchObject({ state: "collecting",
    pending_since: line("mention", true, "other", 1).occurred_at, due_at: "2026-11-01T09:51:31.000Z" });
}));

for (const firstMention of [false, true]) {
  test(`duplicate subscriptions converge to pending: first mentions=${firstMention}`, () => withDb(db => {
    const first = stored(db, line("same", firstMention));
    stored(db, line("later-background", false, "other", 30));
    const duplicate = ingestInboxEvent(db, line("same", !firstMention), options);
    expect(duplicate).toMatchObject({ status: "duplicate", eventId: first.eventId });
    expect(listInboxChatEvents(db, first.inboxChatId).map(e => e.inbox_status)).toEqual(["pending", "context"]);
    expect(normalized(db, first.eventId)).toMatchObject({ hints: { mentions_self: true }, sender: { key: "other" } });
    expect(getInboxChat(db, first.inboxChatId)).toMatchObject({ state: "collecting",
      pending_since: line("same").occurred_at, due_at: "2026-11-01T09:52:00.000Z" });
    const before = getInboxChat(db, first.inboxChatId);
    ingestInboxEvent(db, line("same", true, "other", 99), options);
    expect(getInboxChat(db, first.inboxChatId)).toEqual(before);
  }));
}

for (const guard of ["self", "plugin-self", "excluded", "person-excluded", "history", "allowPending", "decision", "covered", "triage"] as const) {
  test(`duplicate mention preserves ${guard} guard`, () => withDb(db => {
    const event = line("guard", false, guard === "self" ? "self" : "other");
    if (guard === "plugin-self") event.is_self = true;
    const extra = guard === "history" ? { origin: "history" as const } : guard === "allowPending" ? { allowPending: false } : {};
    const first = stored(db, event, extra);
    if (guard === "excluded" || guard === "triage") setInboxChatTier(db, first.inboxChatId, guard);
    if (guard === "person-excluded") setInboxPersonTier(db, options.source, "other", "excluded");
    if (guard === "decision") db.sqlite.run("update external_events set inbox_decision_id=123 where id=?", [first.eventId]);
    if (guard === "covered") db.sqlite.run("update external_events set inbox_status='covered' where id=?", [first.eventId]);
    const before = getInboxChat(db, first.inboxChatId);
    ingestInboxEvent(db, { ...event, hints: { mentions_self: true } }, { ...options, ...extra });
    expect(listInboxChatEvents(db, first.inboxChatId)[0]!.inbox_status).toBe(guard === "covered" ? "covered" : "context");
    expect(normalized(db, first.eventId).hints.mentions_self).toBe(false);
    expect(getInboxChat(db, first.inboxChatId)).toEqual(before);
  }));
}

test("fresh mentions respect self, excluded and pending controls", () => withDb(db => {
  expect(stored(db, line("self", true, "self")).inboxStatus).toBe("context");
  expect(stored(db, { ...line("plugin-self", true), is_self: true }).inboxStatus).toBe("context");
  expect(stored(db, line("history", true), { origin: "history" }).inboxStatus).toBe("context");
  const first = stored(db, line("disabled", true), { allowPending: false });
  expect(first.inboxStatus).toBe("context");
  setInboxChatTier(db, first.inboxChatId, "excluded");
  expect(ingestInboxEvent(db, line("excluded", true), options).status).toBe("excluded");
  expect(listInboxChatEvents(db, first.inboxChatId)).toHaveLength(4);
}));

for (const duplicate of [false, true]) {
  test(`scheduler triages mention with 30 prior group messages (duplicate=${duplicate})`, () => withDb(async db => {
    const prior = Array.from({ length: 32 }, (_, i) => stored(db, line(`prior-${i}`, false, "other", i)));
    const mention = stored(db, line("question", !duplicate, "other", 40));
    if (duplicate) ingestInboxEvent(db, line("question", true, "other", 40), options);
    const jobs: InboxTriageJob[] = [];
    const scheduler = createInboxScheduler(db, { now: () => now, triage: async job => {
      jobs.push(job);
      return { status: "applied" };
    } });
    expect(scheduler.tick()).toBe(1);
    await scheduler.idle();
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.pendingEventIds).toEqual([mention.eventId]);
    const context = buildTriageContext(db, job, { now });
    expect(context.prior.map(e => e.event_id)).toEqual(prior.slice(2).map(e => e.eventId));
    expect(context.triage_refs).toEqual([`e${mention.eventId}`]);
    expect(context.blocks.prior).toContain("text prior-31");
  }));
}
