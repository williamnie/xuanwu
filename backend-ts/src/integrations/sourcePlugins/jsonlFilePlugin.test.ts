/**
 * TD-2 P2 验收：构造数据经 jsonl-file 插件 → 运行时 → Inbox，与直接调用 inboxIngest 的结果一致。
 */
import { expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import { validateSourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { officialPluginsDir } from "./pluginCatalog.ts";
import { SourcePluginRuntime } from "./sourcePluginRuntime.ts";
import { eventLine, withPluginEnv } from "./sourcePluginTestSupport.ts";

const SELF = "u-self";
const at = (minute: number) => new Date(Date.parse("2026-10-30T09:00:00.000Z") + minute * 60_000).toISOString();
const alice = { key: "chat-alice", type: "direct" as const, label: "Alice" };
const team = { key: "chat-team", type: "group" as const, label: "Team" };

const LINES: unknown[] = [
  eventLine("e1", { occurred_at: at(0), chat: alice, sender: { key: "u-alice", name: "Alice" } }),
  eventLine("e2", { occurred_at: at(1), chat: team, sender: { key: "u-bob", name: "Bob" } }),
  // Self message that the plugin mislabels: host must correct it via JSONL_SELF_IDS.
  eventLine("e3", { occurred_at: at(2), chat: alice, sender: { key: SELF, name: "me" }, is_self: false }),
  "this is not json",
  eventLine("e4", { occurred_at: at(3), chat: alice, sender: { key: "u-alice", name: "Alice" }, thread_key: "th-1" }),
  { ...eventLine("e5", { occurred_at: at(4), chat: team, sender: { key: SELF, name: "me" }, is_self: true }), type: undefined },
  eventLine("e1", { occurred_at: at(5), chat: alice, sender: { key: "u-alice", name: "Alice" } }),
  eventLine("bad", { chat: { key: "", type: "direct", label: "" } }),
  { type: "cursor", cursor: "plugin-written-cursor-is-ignored" }
];

function fileText(lines: unknown[]): string {
  return lines.map((line) => typeof line === "string" ? line : JSON.stringify(line)).join("\n") + "\n";
}

function snapshot(db: RunnerDatabase) {
  const chats = db.sqlite.query<Record<string, unknown>, []>(
    `select source, chat_key, thread_key, chat_type, label, reply_target_json, state, pending_since, last_event_at, last_self_at, due_at
     from inbox_chats order by chat_key, thread_key`
  ).all();
  const events = db.sqlite.query<Record<string, unknown>, []>(
    `select e.source, e.provider, e.external_id, e.dedupe_key, e.event_type, e.occurred_at, e.actor, e.content, e.trust_level,
            e.raw_json, e.normalized_message_json, e.sender_key, e.is_self, e.inbox_status, c.chat_key, c.thread_key
     from external_events e join inbox_chats c on c.id = e.inbox_chat_id order by e.external_id`
  ).all();
  const people = db.sqlite.query<Record<string, unknown>, []>("select source, person_key, display_name from inbox_people order by person_key").all();
  return { chats, events, people };
}

test("jsonl-file plugin delivers constructed events into Inbox exactly like direct inboxIngest", async () => {
  await withPluginEnv(async (env) => {
    const file = join(env.root, "events.jsonl");
    writeFileSync(file, fileText(LINES));
    const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
    await runtime.registry.install("jsonl-file");
    runtime.registry.updateSettings("jsonl-file", { values: { JSONL_FILE: file, JSONL_SELF_IDS: [SELF] } });
    // enable() starts the poll loop, which runs once immediately.
    await runtime.enable("jsonl-file");
    const supervisor = runtime.supervisor("jsonl-file")!;
    const deadline = Date.now() + 5000;
    while (supervisor.snapshot().counters.runs < 1 || supervisor.running) {
      if (Date.now() > deadline) throw new Error("poll did not finish");
      await Bun.sleep(20);
    }
    await runtime.stop();

    const health = supervisor.snapshot();
    expect(health.counters).toMatchObject({ events_stored: 5, duplicates: 1, invalid_lines: 1, self_corrected: 1 });
    expect(health.stderr_tail).toContain("skipped line 4: not valid JSON");
    expect(getSourcePlugin(env.db, "jsonl-file")!.cursor).toBe(`line:${LINES.length}`);

    // Direct path on a fresh database with the same validated lines.
    const directRoot = await mkdtemp(join(tmpdir(), "xuanwu-jsonl-direct-"));
    const direct = await openDatabase({ stateDir: join(directRoot, "state") });
    try {
      for (const line of LINES) {
        if (typeof line === "string") continue;
        const validated = validateSourceEventLine({ ...(line as Record<string, unknown>), type: (line as { type?: string }).type ?? "event" });
        if (!validated.ok) continue;
        ingestInboxEvent(direct, validated.event, { source: "jsonl-file", selfIds: [SELF] });
      }
      const viaPlugin = snapshot(env.db);
      expect(viaPlugin.events).toHaveLength(5);
      expect(viaPlugin.chats).toHaveLength(3);
      expect(viaPlugin).toEqual(snapshot(direct));
    } finally {
      direct.close();
      await rm(directRoot, { recursive: true, force: true });
    }
  });
});

test("jsonl-file resumes from its line cursor and replays with a time-scaled delay", async () => {
  await withPluginEnv(async (env) => {
    const file = join(env.root, "replay.jsonl");
    writeFileSync(file, fileText([eventLine("r1", { occurred_at: at(0) })]));
    const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
    await runtime.registry.install("jsonl-file");
    // 60 s of event time at 200x speed → ~300 ms of wall time.
    runtime.registry.updateSettings("jsonl-file", { values: { JSONL_FILE: file, JSONL_REPLAY_SPEED: "200" } });
    const { PluginSupervisor } = await import("./pluginSupervisor.ts");
    const { LocalPluginHost } = await import("./localPluginHost.ts");
    const supervisor = new PluginSupervisor({
      db: env.db, registry: runtime.registry, instanceId: "jsonl-file",
      plugin: runtime.catalog.get("jsonl-file")!, host: new LocalPluginHost()
    });
    await supervisor.pollOnce();
    expect(getSourcePlugin(env.db, "jsonl-file")!.cursor).toBe("line:1");

    appendFileSync(file, fileText([eventLine("r2", { occurred_at: at(1) }), eventLine("r3", { occurred_at: at(2) })]));
    const started = Date.now();
    await supervisor.pollOnce();
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(getSourcePlugin(env.db, "jsonl-file")!.cursor).toBe("line:3");
    // r1 was not re-sent: the second run started at the saved cursor.
    expect(supervisor.snapshot().counters).toMatchObject({ events_stored: 3, duplicates: 0 });
  });
});
