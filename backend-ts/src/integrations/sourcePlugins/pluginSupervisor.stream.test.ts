import { expect, test } from "bun:test";
import { listPiGuardianAlerts } from "../../db/repositories/pi/guardianAlerts.ts";
import { getSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import {
  countRows, eventLine, fakeSupervisor, installFake, isAlive, printLines, SLEEP_FOREVER, waitFor, withPluginEnv, writeFakePlugin
} from "./sourcePluginTestSupport.ts";
import { SourcePluginRuntime } from "./sourcePluginRuntime.ts";

const STREAM = { mode: "stream", stop_grace_ms: 1000 };
const events = (db: Parameters<typeof countRows>[0]) => countRows(db, "select count(*) as n from external_events");

test("crashed stream plugin restarts with backoff and resets after stable runs", async () => {
  await withPluginEnv(async (env) => {
    // Each run emits one new event (id from a counter file) then crashes.
    writeFakePlugin(env.pluginsDir, "crashy", `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      const n = existsSync("count") ? Number(readFileSync("count", "utf8")) + 1 : 1;
      writeFileSync("count", String(n));
      console.log(JSON.stringify({ ...${JSON.stringify(eventLine("x"))}, id: "run-" + n }));
      process.exit(1);
    `, STREAM);
    const registry = await installFake(env, "crashy");
    const supervisor = fakeSupervisor(env, registry, "crashy", { backoffMs: [300, 300], stableMs: 60_000 });
    await supervisor.start();
    await waitFor(() => supervisor.snapshot().state === "disconnected", 3000, "disconnected");
    expect(supervisor.snapshot()).toMatchObject({ reason: "restarting", reconnect_attempts: 1 });
    await waitFor(() => events(env.db) >= 3, 5000, "three runs");
    expect(supervisor.snapshot().reconnect_attempts).toBeGreaterThanOrEqual(2);
    await supervisor.stop();
    expect(supervisor.snapshot().state).toBe("disabled");
    // Persisted health is visible without the live supervisor.
    expect(getSourcePlugin(env.db, "crashy")!.health.state).toBe("disabled");

    const stable = fakeSupervisor(env, registry, "crashy", { backoffMs: [50, 5000], stableMs: 0 });
    await stable.start();
    await waitFor(() => events(env.db) >= 6, 5000, "stable restarts");
    // stableMs=0 → every run counts as stable, so backoff never escalates to 5s.
    expect(stable.snapshot().reconnect_attempts).toBe(1);
    await stable.stop();
  });
});

test("plugin ignoring SIGTERM is SIGKILLed after grace, together with its process group", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "stubborn", `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      process.on("SIGTERM", () => {});
      process.stdin.on("end", () => {});
      const child = spawn("sleep", ["300"], { stdio: "ignore" });
      writeFileSync("child.pid", String(child.pid));
      ${printLines([{ type: "status", state: "connected" }])}
      ${SLEEP_FOREVER}
    `, STREAM);
    const registry = await installFake(env, "stubborn");
    const supervisor = fakeSupervisor(env, registry, "stubborn");
    await supervisor.start();
    await waitFor(() => supervisor.snapshot().plugin_status === "connected", 3000, "connected");
    const pid = supervisor.snapshot().pid;
    const childPid = Number(await Bun.file(`${env.pluginsDir}/stubborn/child.pid`).text());
    expect(isAlive(pid) && isAlive(childPid)).toBe(true);
    const started = Date.now();
    await supervisor.stop();
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(supervisor.snapshot().last_exit?.signal).toBe("SIGKILL");
    await waitFor(() => !isAlive(pid) && !isAlive(childPid), 2000, "process group gone");
  });
});

test("plugin that exits on stdin close stops gracefully without SIGKILL", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "polite", `
      process.on("SIGTERM", () => {});
      process.stdin.on("end", () => process.exit(0));
      process.stdin.resume();
      ${printLines([{ type: "status", state: "connected" }])}
      ${SLEEP_FOREVER}
    `, { mode: "stream", stop_grace_ms: 5000 });
    const registry = await installFake(env, "polite");
    const supervisor = fakeSupervisor(env, registry, "polite");
    await supervisor.start();
    await waitFor(() => supervisor.snapshot().plugin_status === "connected", 3000, "connected");
    const started = Date.now();
    await supervisor.stop();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(supervisor.snapshot().last_exit).toMatchObject({ code: 0, signal: null });
  });
});

test("invalid and oversized lines are dropped and degrade health; valid events and cursors still flow", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "messy", `
      ${printLines(["not json", eventLine("bad", { is_self: undefined }), eventLine("ok-1")])}
      console.log(JSON.stringify(${JSON.stringify(eventLine("huge"))}).replace('"text huge"', JSON.stringify("x".repeat(300 * 1024))));
      ${printLines([eventLine("ok-2"), { type: "cursor", cursor: "c-2" }])}
      ${SLEEP_FOREVER}
    `, STREAM);
    const registry = await installFake(env, "messy");
    const supervisor = fakeSupervisor(env, registry, "messy");
    await supervisor.start();
    await waitFor(() => getSourcePlugin(env.db, "messy")!.cursor === "c-2", 3000, "cursor saved");
    const health = supervisor.snapshot();
    expect(health.counters).toMatchObject({ events_stored: 2, invalid_lines: 2, oversize_lines: 1, cursors_saved: 1 });
    expect(health.state).toBe("degraded");
    expect(Object.keys(health.issues).sort()).toEqual(["invalid_line", "oversize_line"]);
    expect(countRows(env.db, "select count(*) as n from external_events where external_id='huge'")).toBe(0);
    await supervisor.stop();
  });
});

test("stream cursor is saved only after the events before it are stored; rate limiting drops lines and blocks the cursor", async () => {
  await withPluginEnv(async (env) => {
    const burst = Array.from({ length: 20 }, (_, index) => eventLine(`r-${index}`));
    writeFakePlugin(env.pluginsDir, "flood", `
      ${printLines([eventLine("first"), { type: "cursor", cursor: "after-first" }])}
      await Bun.sleep(1200);
      ${printLines([...burst, { type: "cursor", cursor: "after-burst" }])}
      ${SLEEP_FOREVER}
    `, STREAM);
    const registry = await installFake(env, "flood");
    const supervisor = fakeSupervisor(env, registry, "flood", { linesPerSecond: 5 });
    await supervisor.start();
    await waitFor(() => getSourcePlugin(env.db, "flood")!.cursor === "after-first", 3000, "first cursor");
    expect(countRows(env.db, "select count(*) as n from external_events where external_id='first'")).toBe(1);
    await waitFor(() => supervisor.snapshot().counters.rate_dropped > 0, 3000, "rate drop");
    await Bun.sleep(200);
    const health = supervisor.snapshot();
    expect(health.counters.events_stored).toBe(6);
    expect(health.counters.rate_dropped).toBe(16);
    expect(health.state).toBe("degraded");
    // Dropped events must be re-fetchable, so the later cursor is not persisted.
    expect(getSourcePlugin(env.db, "flood")!.cursor).toBe("after-first");
    await supervisor.stop();
  });
});

test("restart circuit breaker: too many restarts within the window → failed + Attention", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "doomed", "console.error('fatal: cannot connect'); process.exit(3);", STREAM);
    const runtime = new SourcePluginRuntime({
      db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }],
      supervisor: { backoffMs: [20], circuit: { maxRestarts: 3, windowMs: 60_000 } }, log: () => {}
    });
    await runtime.registry.install("doomed");
    await runtime.enable("doomed");
    const supervisor = runtime.supervisor("doomed")!;
    await waitFor(() => supervisor.snapshot().state === "failed", 5000, "circuit open");
    const health = supervisor.snapshot();
    expect(health.reason).toBe("circuit_open");
    expect(health.counters.runs).toBe(4);
    expect(health.stderr_tail).toContain("fatal: cannot connect");
    await Bun.sleep(150);
    expect(supervisor.snapshot().counters.runs).toBe(4);
    const alerts = listPiGuardianAlerts(env.db, { alertType: "source_plugin_failed" });
    expect(alerts.map((alert) => alert.run_group_id)).toEqual(["source-plugin:doomed"]);
    expect(runtime.health()[0]!.health.state).toBe("failed");
    await runtime.stop();
  });
});

test("status auth_required stops the plugin without restarting", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "loggedout", `
      ${printLines([{ type: "status", state: "auth_required", detail: "please log in" }])}
      ${SLEEP_FOREVER}
    `, STREAM);
    const registry = await installFake(env, "loggedout");
    const supervisor = fakeSupervisor(env, registry, "loggedout", { backoffMs: [20] });
    await supervisor.start();
    await waitFor(() => supervisor.snapshot().state === "failed" && !supervisor.running, 5000, "auth failure");
    expect(supervisor.snapshot()).toMatchObject({ reason: "auth_required", last_error: "please log in" });
    await Bun.sleep(150);
    expect(supervisor.snapshot().counters.runs).toBe(1);
    await supervisor.stop();
  });
});
