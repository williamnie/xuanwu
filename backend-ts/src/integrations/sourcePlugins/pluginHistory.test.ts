import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getSourcePlugin, updateSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import type { CatchUpReport } from "./pluginGaps.ts";
import { eventLine, printLines, SLEEP_FOREVER, waitFor, withPluginEnv, writeFakePlugin, type PluginTestEnv } from "./sourcePluginTestSupport.ts";
import { SourcePluginRuntime } from "./sourcePluginRuntime.ts";

/** 假 history 脚本：记录请求；返回 history.jsonl 里属于该会话的全部行（故意不按时间窗过滤，由宿主把关）。 */
const HISTORY_SCRIPT = `
  import { appendFileSync, existsSync, readFileSync } from "node:fs";
  const request = JSON.parse(await Bun.stdin.text());
  appendFileSync("history-calls.log", JSON.stringify(request) + "\\n");
  if (existsSync("history-fail")) { console.error("error: api down"); process.exit(1); }
  if (existsSync("history-hang")) setInterval(() => {}, 1000);
  else {
    const lines = existsSync("history.jsonl") ? readFileSync("history.jsonl", "utf8").split("\\n").filter(Boolean) : [];
    for (const line of lines) {
      let key = "";
      try { key = JSON.parse(line).chat.key; } catch { console.log(line); continue; }
      if (key === request.chat.key) console.log(line);
    }
  }
`;

const SELF = { key: "u-self", name: "me" };
const iso = (ms: number) => new Date(ms).toISOString();

async function historyRuntime(
  env: PluginTestEnv, streamScript: string, source: Record<string, unknown> = {}, onCatchUp?: (report: CatchUpReport) => void
): Promise<SourcePluginRuntime> {
  const dir = writeFakePlugin(env.pluginsDir, "chat", streamScript, {
    mode: "stream", stop_grace_ms: 1000, catch_up: "history",
    history: { command: { executable: "bun", args: ["history.ts"] }, timeout_ms: 30_000 },
    ...source
  });
  writeFileSync(join(dir, "history.ts"), HISTORY_SCRIPT);
  const runtime = new SourcePluginRuntime({
    db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {},
    supervisor: { historyTimeoutMs: 800, catchUpDelayMs: 50, backoffMs: [50], onCatchUp }
  });
  await runtime.registry.install("chat");
  await runtime.enable("chat");
  return runtime;
}

function writeHistory(env: PluginTestEnv, lines: unknown[]): void {
  writeFileSync(join(env.pluginsDir, "chat", "history.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n"));
}

function historyCalls(env: PluginTestEnv): Array<Record<string, unknown>> {
  const file = join(env.pluginsDir, "chat", "history-calls.log");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [];
}

function eventRow(env: PluginTestEnv, id: string) {
  return env.db.sqlite.query<{ origin: string; inbox_status: string; is_self: number }, [string]>(
    "select origin, inbox_status, is_self from external_events where external_id=?"
  ).get(id);
}

test("history reads one chat, stores with origin=history as context only, and dedupes against live events", async () => {
  await withPluginEnv(async (env) => {
    const now = Date.now();
    const runtime = await historyRuntime(env, `${printLines([eventLine("live-1", { occurred_at: iso(now - 5000) })])}\n${SLEEP_FOREVER}`);
    await waitFor(() => eventRow(env, "live-1") !== null, 3000, "live event");
    writeHistory(env, [
      eventLine("live-1", { occurred_at: iso(now - 5000) }),
      eventLine("h-other", { occurred_at: iso(now - 60_000) }),
      eventLine("h-self", { occurred_at: iso(now - 50_000), is_self: true, sender: SELF }),
      eventLine("h-chat-b", { chat: { key: "chat-b", type: "direct", label: "B" } })
    ]);
    writeFileSync(join(env.pluginsDir, "chat", "history.jsonl"), `${readFileSync(join(env.pluginsDir, "chat", "history.jsonl"), "utf8")}\nnot json`);
    const request = {
      chat: { key: "chat-a", type: "direct" as const, label: "A" }, reply_target: { to: "u-a" },
      start: iso(now - 3600_000), end: iso(now), limit: 30
    };
    const result = await runtime.history("chat", request);
    expect(result).toMatchObject({ ok: true, stored: 2, pending: 0, duplicates: 1, invalid: 1 });
    expect(historyCalls(env)).toEqual([request]);
    expect(eventRow(env, "h-other")).toEqual({ origin: "history", inbox_status: "context", is_self: 0 });
    expect(eventRow(env, "h-self")).toEqual({ origin: "history", inbox_status: "context", is_self: 1 });
    expect(eventRow(env, "live-1")).toEqual({ origin: "", inbox_status: "pending", is_self: 0 });
    expect(eventRow(env, "h-chat-b")).toBeNull();

    expect(await runtime.history("chat", { ...request, limit: 101 })).toMatchObject({ ok: false, error: expect.stringContaining("limit") });
    expect(await runtime.history("missing", request)).toMatchObject({ ok: false, error: expect.stringContaining("not running") });
    await runtime.stop();
  });
});

test("history failure and timeout report ok=false and degrade health", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await historyRuntime(env, SLEEP_FOREVER);
    const request = { chat: { key: "chat-a", type: "direct" as const, label: "A" }, reply_target: null, start: iso(0), end: iso(Date.now()), limit: 10 };
    writeFileSync(join(env.pluginsDir, "chat", "history-fail"), "");
    const failed = await runtime.history("chat", request);
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining("exited with code 1") });
    expect(runtime.supervisor("chat")!.snapshot()).toMatchObject({ state: "degraded" });
    expect(Object.keys(runtime.supervisor("chat")!.snapshot().issues)).toContain("history_failed");

    rmSync(join(env.pluginsDir, "chat", "history-fail"));
    writeFileSync(join(env.pluginsDir, "chat", "history-hang"), "");
    const hung = await runtime.history("chat", request);
    expect(hung).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
    await runtime.stop();
  });
});

test("messages sent while the plugin was stopped are caught up via history and enter triage as pending", async () => {
  await withPluginEnv(async (env) => {
    const reports: CatchUpReport[] = [];
    const t0 = Date.now();
    // Live stream: one message in chat-a and one in a group (context_only by default).
    const runtime = await historyRuntime(env, `${printLines([
      eventLine("m-1", { occurred_at: iso(t0 - 10_000) }),
      eventLine("g-1", { occurred_at: iso(t0 - 10_000), chat: { key: "group-a", type: "group", label: "G" }, sender: { key: "u-b", name: "B" } })
    ])}\n${SLEEP_FOREVER}`, {}, (report) => reports.push(report));
    await waitFor(() => eventRow(env, "g-1") !== null, 3000, "live events");
    // Triage has consumed m-1; the chat is idle again.
    env.db.sqlite.run("update external_events set inbox_status='covered' where external_id='m-1'");
    env.db.sqlite.run("update inbox_chats set state='idle', pending_since='', due_at='' where chat_key='chat-a'");

    await runtime.disable("chat");
    const gaps = getSourcePlugin(env.db, "chat")!.gaps as Array<{ start: string; end: string }>;
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.end).toBe("");
    const stoppedAt = Date.parse(gaps[0]!.start);

    // While stopped: the counterpart writes twice, the user replies from another client,
    // and the group chats. The plugin's history also returns an old, never-seen message.
    await Bun.sleep(30);
    writeHistory(env, [
      eventLine("m-1", { occurred_at: iso(t0 - 10_000) }),
      eventLine("old-unseen", { occurred_at: iso(stoppedAt - 2 * 3600_000) }),
      eventLine("gap-1", { occurred_at: iso(stoppedAt + 5) }),
      eventLine("gap-self", { occurred_at: iso(stoppedAt + 10), is_self: true, sender: SELF }),
      eventLine("gap-2", { occurred_at: iso(stoppedAt + 15) }),
      eventLine("gap-group", { occurred_at: iso(stoppedAt + 5), chat: { key: "group-a", type: "group", label: "G" }, sender: { key: "u-b", name: "B" } }),
      eventLine("gap-unknown-chat", { occurred_at: iso(stoppedAt + 5), chat: { key: "chat-new", type: "direct", label: "N" } })
    ]);
    await runtime.enable("chat");
    await waitFor(() => reports.length === 1, 5000, "catch-up");
    expect(reports[0]).toMatchObject({ gaps: 1, chats: 2, calls: 2, failures: 0, stored: 5, pending: 2 });

    expect(eventRow(env, "gap-1")).toEqual({ origin: "history", inbox_status: "pending", is_self: 0 });
    expect(eventRow(env, "gap-2")).toEqual({ origin: "history", inbox_status: "pending", is_self: 0 });
    expect(eventRow(env, "gap-self")).toEqual({ origin: "history", inbox_status: "context", is_self: 1 });
    // Outside the gap window → context only; tier rules still apply (group stays context_only).
    expect(eventRow(env, "old-unseen")).toEqual({ origin: "history", inbox_status: "context", is_self: 0 });
    expect(eventRow(env, "gap-group")).toEqual({ origin: "history", inbox_status: "context", is_self: 0 });
    expect(eventRow(env, "m-1")!.inbox_status).toBe("covered");
    // Only chats with recent messages are queried.
    expect(eventRow(env, "gap-unknown-chat")).toBeNull();
    expect(findInboxChat(env.db, "chat", "chat-a")).toMatchObject({ state: "collecting" });

    const call = historyCalls(env).find((item) => (item.chat as { key: string }).key === "chat-a")!;
    expect(Date.parse(call.start as string)).toBeLessThanOrEqual(stoppedAt - 60_000);
    expect(call).toMatchObject({ limit: 100, reply_target: { to: "u-a" } });
    expect(getSourcePlugin(env.db, "chat")!.gaps).toEqual([]);
    await runtime.stop();
  });
});

test("failed catch-up keeps the gap and retries on the next reconnect, then gives up after the attempt limit", async () => {
  await withPluginEnv(async (env) => {
    const reports: CatchUpReport[] = [];
    const runtime = await historyRuntime(env, `${printLines([eventLine("m-1", { occurred_at: iso(Date.now()) })])}\n${SLEEP_FOREVER}`, {}, (report) => reports.push(report));
    await waitFor(() => eventRow(env, "m-1") !== null, 3000, "live event");
    writeFileSync(join(env.pluginsDir, "chat", "history-fail"), "");
    for (let round = 1; round <= 3; round += 1) {
      await runtime.disable("chat");
      await runtime.enable("chat");
      await waitFor(() => reports.length === round, 5000, `catch-up ${round}`);
    }
    const gaps = getSourcePlugin(env.db, "chat")!.gaps as Array<Record<string, unknown>>;
    // Rounds 1–2 keep a failed gap each; round 3 is the third attempt for the first gap → abandoned.
    expect(gaps[0]).toMatchObject({ attempts: 3, abandoned: true });
    expect(String(gaps[0]!.error)).toContain("api down");
    expect(Object.keys(runtime.supervisor("chat")!.snapshot().issues)).toContain("catch_up_failed");
    await runtime.stop();
  });
});

test("host crash: a persisted running health opens a gap at the last snapshot time on next start", async () => {
  await withPluginEnv(async (env) => {
    const reports: CatchUpReport[] = [];
    const runtime = await historyRuntime(env, SLEEP_FOREVER, {}, (report) => reports.push(report));
    await runtime.stop();
    updateSourcePlugin(env.db, "chat", { enabled: true, gaps: [], health: { running: true, checked_at: iso(Date.now() - 600_000) } });
    const next = new SourcePluginRuntime({
      db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {},
      supervisor: { catchUpDelayMs: 3_600_000 }
    });
    await next.start();
    await waitFor(() => next.supervisor("chat")?.running === true, 3000, "relaunched");
    const gaps = next.supervisor("chat")!.gaps();
    expect(gaps).toHaveLength(1);
    expect(Date.now() - Date.parse(gaps[0]!.start)).toBeGreaterThanOrEqual(600_000);
    expect(gaps[0]!.end).not.toBe("");
    await next.stop();
  });
});

test("catch_up=none only records gaps; catch_up=cursor records nothing", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await historyRuntime(env, SLEEP_FOREVER, { catch_up: "none" });
    await runtime.disable("chat");
    await runtime.enable("chat");
    await Bun.sleep(150);
    expect(runtime.supervisor("chat")!.gaps()).toHaveLength(1);
    expect(historyCalls(env)).toEqual([]);
    expect(await runtime.supervisor("chat")!.catchUpNow()).toBeNull();
    await runtime.stop();
  });
  await withPluginEnv(async (env) => {
    const runtime = await historyRuntime(env, SLEEP_FOREVER, { catch_up: "cursor" });
    await runtime.disable("chat");
    expect(getSourcePlugin(env.db, "chat")!.gaps).toEqual([]);
    await runtime.stop();
  });
});
