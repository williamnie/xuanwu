import { afterEach, beforeEach, expect, test } from "bun:test";
import { getSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import { countRows, eventLine, fakeSupervisor, installFake, printLines, SLEEP_FOREVER, withPluginEnv, writeFakePlugin } from "./sourcePluginTestSupport.ts";

const POLL = { mode: "poll" };

beforeEach(() => { process.env.XUANWU_TEST_LEAK = "host-secret"; });
afterEach(() => { delete process.env.XUANWU_TEST_LEAK; });

test("poll gets a minimal environment with settings, cursor and source; cursor saved only on success", async () => {
  await withPluginEnv(async (env) => {
    // Echoes its env names and cursor into the event text; fails when FAIL_NEXT is set.
    writeFakePlugin(env.pluginsDir, "poller", `
      const n = Number((process.env.XUANWU_CURSOR || "n:0").split(":")[1]) + 1;
      const text = JSON.stringify({ keys: Object.keys(process.env).sort(), cursor: process.env.XUANWU_CURSOR, source: process.env.XUANWU_SOURCE, self: process.env.FAKE_SELF });
      console.log(JSON.stringify({ ...${JSON.stringify(eventLine("x"))}, id: "p-" + n + (process.env.FAIL_NEXT === "true" ? "-fail" : ""), text }));
      console.log(JSON.stringify({ type: "cursor", cursor: "n:" + n }));
      process.exit(process.env.FAIL_NEXT === "true" ? 1 : 0);
    `, POLL, { settings: [
      { key: "FAKE_SELF", label: "self", type: "list", role: "self_id", default: ["u-self"] },
      { key: "FAIL_NEXT", label: "fail", type: "bool", default: false }
    ] });
    const registry = await installFake(env, "poller");
    const supervisor = fakeSupervisor(env, registry, "poller");

    const first = await supervisor.pollOnce();
    expect(first?.exit.code).toBe(0);
    expect(getSourcePlugin(env.db, "poller")!.cursor).toBe("n:1");
    const row = env.db.sqlite.query<{ content: string }, []>("select content from external_events where external_id='p-1'").get()!;
    const seen = JSON.parse(row.content) as { keys: string[]; cursor: string; source: string; self: string };
    expect(seen.cursor).toBe("");
    expect(seen.source).toBe("poller");
    expect(seen.self).toBe('["u-self"]');
    expect(seen.keys).not.toContain("XUANWU_TEST_LEAK");
    const allowed = new Set(["PATH", "HOME", "LANG", "TZ", "XUANWU_CURSOR", "XUANWU_SOURCE", "FAKE_SELF", "FAIL_NEXT"]);
    // Bun may add a handful of its own runtime variables to the child; none of the host's.
    expect(seen.keys.filter((key) => !allowed.has(key) && !key.startsWith("BUN_") && key !== "NODE")).toEqual([]);
    expect(supervisor.snapshot().state).toBe("healthy");

    // Failed run: events are still stored (dedupe protects replays) but the cursor does not move.
    registry.updateSettings("poller", { values: { FAIL_NEXT: true } });
    const failed = await supervisor.pollOnce();
    expect(failed?.exit.code).toBe(1);
    expect(countRows(env.db, "select count(*) as n from external_events where external_id='p-2-fail'")).toBe(1);
    expect(getSourcePlugin(env.db, "poller")!.cursor).toBe("n:1");
    expect(supervisor.snapshot()).toMatchObject({ state: "degraded", issues: { run_failed: { detail: "exited with code 1" } } });

    // Next successful run resumes from the old cursor and becomes healthy again.
    registry.updateSettings("poller", { values: { FAIL_NEXT: false } });
    await supervisor.pollOnce();
    expect(getSourcePlugin(env.db, "poller")!.cursor).toBe("n:2");
    expect(supervisor.snapshot().state).toBe("healthy");
  });
});

test("poll timeout stops the process and keeps the cursor; overlapping polls are skipped", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "slow", `
      ${printLines([eventLine("s-1"), { type: "cursor", cursor: "slow-1" }])}
      ${SLEEP_FOREVER}
    `, POLL);
    const registry = await installFake(env, "slow");
    const supervisor = fakeSupervisor(env, registry, "slow", { pollTimeoutMs: 300 });
    const running = supervisor.pollOnce();
    await Bun.sleep(50);
    expect(await supervisor.pollOnce()).toBeNull();
    const result = await running;
    expect(result?.exit.requested).toBe(true);
    expect(countRows(env.db, "select count(*) as n from external_events where external_id='s-1'")).toBe(1);
    expect(getSourcePlugin(env.db, "slow")!.cursor).toBe("");
    expect(supervisor.snapshot().issues.run_failed?.detail).toBe("timed out after 300ms");
  });
});

test("started poll loop runs on its interval until stopped", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "ticker", `
      console.log(JSON.stringify({ ...${JSON.stringify(eventLine("x"))}, id: "t-" + Date.now() + Math.random() }));
    `, POLL);
    const registry = await installFake(env, "ticker");
    const supervisor = fakeSupervisor(env, registry, "ticker", { pollIntervalMs: 50 });
    await supervisor.start();
    const deadline = Date.now() + 5000;
    while (countRows(env.db, "select count(*) as n from external_events") < 3 && Date.now() < deadline) await Bun.sleep(20);
    await supervisor.stop();
    const total = countRows(env.db, "select count(*) as n from external_events");
    expect(total).toBeGreaterThanOrEqual(3);
    await Bun.sleep(200);
    expect(countRows(env.db, "select count(*) as n from external_events")).toBe(total);
  });
});
