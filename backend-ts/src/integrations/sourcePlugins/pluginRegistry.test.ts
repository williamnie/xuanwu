import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { PluginCatalog, isListedPlugin, officialPluginsDir } from "./pluginCatalog.ts";
import { resolvePluginCommand, settingsEnv } from "./pluginEnv.ts";
import { PluginRegistry } from "./pluginRegistry.ts";
import { eventLine, withPluginEnv, writeFakePlugin } from "./sourcePluginTestSupport.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";

test("official catalog ships a valid jsonl-file poll plugin", () => {
  const catalog = new PluginCatalog([{ dir: officialPluginsDir(), origin: "catalog" }]);
  expect(catalog.diagnostics).toEqual([]);
  const plugin = catalog.get("jsonl-file")!;
  expect(plugin.origin).toBe("catalog");
  expect(plugin.manifest.source.mode).toBe("poll");
  expect(plugin.manifest.settings?.find((setting) => setting.role === "self_id")?.key).toBe("JSONL_SELF_IDS");
});

test("catalog skips invalid dirs, rejects id mismatch and lets official plugins win", async () => {
  await withPluginEnv(async ({ root, pluginsDir }) => {
    const official = join(root, "official");
    writeFakePlugin(official, "demo", "", { mode: "poll" });
    writeFakePlugin(pluginsDir, "demo", "", { mode: "poll" });
    mkdirSync(join(pluginsDir, "broken"));
    writeFileSync(join(pluginsDir, "broken", "manifest.json"), "{");
    mkdirSync(join(pluginsDir, "renamed"));
    writeFileSync(join(pluginsDir, "renamed", "manifest.json"), JSON.stringify({
      manifest_version: "pi-cli-connector.v1", id: "other", name: "x", kind: "cli",
      source: { mode: "poll", command: { executable: "bun", args: ["a.ts"] } }
    }));
    const catalog = new PluginCatalog([{ dir: pluginsDir, origin: "local" }, { dir: official, origin: "catalog" }]);
    expect(catalog.list().map((plugin) => [plugin.id, plugin.origin])).toEqual([["demo", "catalog"]]);
    expect(catalog.diagnostics.map((item) => item.reason)).toEqual([
      expect.stringContaining("$"),
      expect.stringContaining("duplicate plugin id demo"),
      "directory name renamed must equal manifest id other"
    ]);
  });
});

test("registry install / settings / enable / upgrade / uninstall are audited; secrets only as refs", async () => {
  await withPluginEnv(async ({ db, pluginsDir }) => {
    const settings = [
      { key: "SELF", label: "self", type: "list", role: "self_id", default: [] },
      { key: "KINDS", label: "kinds", type: "multi", options: ["a", "b"], default: ["a"] },
      { key: "OLD", label: "old", type: "text", default: "x" },
      { key: "TOKEN", label: "token", type: "secret" }
    ];
    writeFakePlugin(pluginsDir, "demo", "", { mode: "poll" }, { settings });
    const registry = new PluginRegistry(db, new PluginCatalog([{ dir: pluginsDir, origin: "local" }]));
    const installed = await registry.install("demo");
    expect(installed).toMatchObject({ enabled: false, origin: "local", host: "local", settings: { SELF: [], KINDS: ["a"], OLD: "x" } });
    await expect(registry.install("demo")).rejects.toThrow("already installed");
    await expect(registry.install("nope")).rejects.toThrow("not in the catalog");

    expect(() => registry.updateSettings("demo", { values: { KINDS: ["c"] } })).toThrow("options");
    expect(() => registry.updateSettings("demo", { secretRefs: { TOKEN: "plain-value" } })).toThrow("secret://");
    registry.updateSettings("demo", { values: { SELF: ["u-me", " u-me2 "] }, secretRefs: { TOKEN: "secret://demo/token" } });
    expect(registry.selfIds("demo")).toEqual(["u-me", "u-me2"]);
    registry.setEnabled("demo", true);

    // Upgrade: kept keys survive, removed keys are dropped, new keys get defaults.
    writeFakePlugin(pluginsDir, "demo", "", { mode: "poll" }, {
      version: "2.0.0", settings: [...settings.filter((s) => s.key !== "OLD"), { key: "NEW", label: "n", type: "bool", default: true }]
    });
    const upgraded = new PluginRegistry(db, new PluginCatalog([{ dir: pluginsDir, origin: "local" }]));
    expect(await upgraded.syncVersions()).toEqual(["demo"]);
    expect(upgraded.get("demo")).toMatchObject({
      version: "2.0.0", enabled: true, settings: { SELF: ["u-me", " u-me2 "], KINDS: ["a"], NEW: true },
      secret_refs: { TOKEN: "secret://demo/token" }
    });
    expect(upgraded.get("demo")!.settings.OLD).toBeUndefined();
    expect(upgraded.uninstall("demo")).toBe(true);

    const audit = listPiActionEvents(db).filter((event) => event.event_type.startsWith("source_plugin."));
    expect(audit.map((event) => event.event_type)).toEqual([
      "source_plugin.installed", "source_plugin.settings_changed", "source_plugin.enabled",
      "source_plugin.upgraded", "source_plugin.uninstalled"
    ]);
    expect(audit[1]!.payload_json).not.toContain("secret://");
    expect(JSON.parse(audit[1]!.payload_json)).toMatchObject({ secrets_changed: ["TOKEN"] });
    expect(JSON.parse(audit[3]!.payload_json)).toMatchObject({ from: "1.0.0", to: "2.0.0", dropped_settings: ["OLD"] });
  });
});

test("setting the self id later reclassifies the user's earlier messages as self and stops them waiting for triage", async () => {
  await withPluginEnv(async ({ db, pluginsDir }) => {
    writeFakePlugin(pluginsDir, "demo", "", { mode: "poll" }, {
      settings: [{ key: "SELF", label: "self", type: "text", role: "self_id", required: true }]
    });
    const registry = new PluginRegistry(db, new PluginCatalog([{ dir: pluginsDir, origin: "local" }]));
    await registry.install("demo");
    const ingest = (id: string, sender: string, at: string) => ingestInboxEvent(db, eventLine(id, {
      occurred_at: at, sender: { key: sender, name: sender }
    }) as unknown as SourceEventLine, { source: "demo", selfIds: registry.selfIds("demo"), now: new Date("2026-10-30T09:00:00.000Z") });
    ingest("m1", "u-peer", "2026-10-30T08:00:00.000Z");
    ingest("m2", "u-me", "2026-10-30T08:01:00.000Z");
    const onlyMine = (id: string) => ingestInboxEvent(db, eventLine(id, {
      chat: { key: "chat-b", type: "direct", label: "B" }, sender: { key: "u-me", name: "me" }
    }) as unknown as SourceEventLine, { source: "demo", selfIds: [], now: new Date("2026-10-30T09:00:00.000Z") });
    onlyMine("m3");
    const status = () => db.sqlite.query<{ dedupe_key: string; is_self: number; inbox_status: string }, []>(
      "select dedupe_key, is_self, inbox_status from external_events where source='demo' order by id").all();
    expect(status().map((row) => row.inbox_status)).toEqual(["pending", "pending", "pending"]);

    registry.updateSettings("demo", { values: { SELF: "u-me" } });
    expect(status()).toEqual([
      { dedupe_key: "m1", is_self: 0, inbox_status: "pending" },
      { dedupe_key: "m2", is_self: 1, inbox_status: "context" },
      { dedupe_key: "m3", is_self: 1, inbox_status: "context" }
    ]);
    const chats = db.sqlite.query<{ chat_key: string; state: string; last_self_at: string }, []>(
      "select chat_key, state, last_self_at from inbox_chats where source='demo' order by chat_key").all();
    expect(chats).toEqual([
      { chat_key: "chat-a", state: "collecting", last_self_at: "2026-10-30T08:01:00.000Z" },
      { chat_key: "chat-b", state: "idle", last_self_at: "2026-10-30T08:00:00.000Z" }
    ]);
    const people = db.sqlite.query<{ person_key: string }, []>("select person_key from inbox_people where source='demo' order by person_key").all();
    expect(people.map((row) => row.person_key)).toEqual(["u-peer"]);
    const audit = listPiActionEvents(db).filter((event) => event.event_type === "source_plugin.self_events_reclassified");
    expect(JSON.parse(audit[0]!.payload_json)).toMatchObject({ events: 2, chats: 2 });
    // 再保存同一个 ID 不重复回填。
    registry.updateSettings("demo", { values: { SELF: "u-me" } });
    expect(listPiActionEvents(db).filter((event) => event.event_type === "source_plugin.self_events_reclassified")).toHaveLength(1);
  });
});

test("self id candidates: the sender seen across several direct chats is suggested, nothing is written", async () => {
  await withPluginEnv(async ({ db, pluginsDir }) => {
    writeFakePlugin(pluginsDir, "demo", "", { mode: "poll" }, {
      settings: [{ key: "SELF", label: "self", type: "text", role: "self_id", required: true }]
    });
    const registry = new PluginRegistry(db, new PluginCatalog([{ dir: pluginsDir, origin: "local" }]));
    await registry.install("demo");
    expect(registry.selfIdCandidates("demo")).toEqual([]);
    let n = 0;
    const say = (chat: string, sender: string, name: string, type = "direct") => ingestInboxEvent(db, eventLine(`m${++n}`, {
      chat: { key: chat, type, label: chat }, sender: { key: sender, name }
    }) as unknown as SourceEventLine, { source: "demo", selfIds: [], now: new Date("2026-10-30T09:00:00.000Z") });
    say("d-a", "u-a", "甲"); say("d-a", "u-me", "我");
    say("d-b", "u-b", "乙"); say("d-b", "u-me", "我");
    say("d-c", "u-c", "丙"); say("d-c", "u-me", "我");
    say("g-1", "u-a", "甲", "group"); say("g-1", "u-me", "我", "group");
    const candidates = registry.selfIdCandidates("demo");
    expect(candidates.map((c) => [c.sender_key, c.name, c.direct_chats, c.chats, c.likely])).toEqual([["u-me", "我", 3, 4, true]]);
    expect(registry.selfIds("demo")).toEqual([]);
  });
});

test("failing setup or missing requirements abort install", async () => {
  await withPluginEnv(async ({ db, pluginsDir }) => {
    writeFakePlugin(pluginsDir, "needy", "", { mode: "poll" }, { requires: [{ bin: "xuanwu-definitely-missing-bin" }] });
    writeFakePlugin(pluginsDir, "badsetup", "", { mode: "poll" }, { setup: { command: { executable: "false" } } });
    const registry = new PluginRegistry(db, new PluginCatalog([{ dir: pluginsDir, origin: "local" }]));
    await expect(registry.install("needy")).rejects.toThrow("xuanwu-definitely-missing-bin");
    await expect(registry.install("badsetup")).rejects.toThrow("setup failed");
    expect(registry.list()).toEqual([]);
  });
});

test("settings are passed as environment values", () => {
  expect(settingsEnv([
    { key: "A", label: "a", type: "text" },
    { key: "B", label: "b", type: "bool", default: false },
    { key: "C", label: "c", type: "multi", options: ["x", "y"], default: ["x"] },
    { key: "S", label: "s", type: "secret" },
    { key: "U", label: "u", type: "text" }
  ], { A: "hello", C: ["x", "y"] }, { S: "resolved" })).toEqual({ A: "hello", B: "false", C: '["x","y"]', S: "resolved" });
});

test("bun plugin commands never depend on a bun binary in PATH", () => {
  const env = { HOME: "/h" };
  expect(resolvePluginCommand("dws", env, "/x/xuanwu", true)).toEqual({ executable: "dws", env });
  expect(resolvePluginCommand("bun", env, "/opt/bun/bin/bun", false)).toEqual({ executable: "/opt/bun/bin/bun", env });
  // 编译后的发布二进制：用自己充当 bun，用户机器上不需要另装 bun。
  expect(resolvePluginCommand("bun", env, "/home/u/.local/bin/xuanwu", true)).toEqual({
    executable: "/home/u/.local/bin/xuanwu", env: { HOME: "/h", BUN_BE_BUN: "1" }
  });
  expect(env).toEqual({ HOME: "/h" });
});

test("unlisted official plugins (Gmail) stay hidden until installed", () => {
  const catalog = new PluginCatalog([{ dir: officialPluginsDir(), origin: "catalog" }]);
  const gmail = catalog.get("gmail")!;
  expect(isListedPlugin(gmail, false)).toBe(false);
  expect(isListedPlugin(gmail, true)).toBe(true);
  expect(isListedPlugin({ id: "gmail", origin: "local" }, false)).toBe(true);
  expect(isListedPlugin(catalog.get("dingtalk")!, false)).toBe(true);
});
