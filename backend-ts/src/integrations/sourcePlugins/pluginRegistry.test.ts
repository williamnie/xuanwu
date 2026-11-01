import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { PluginCatalog, officialPluginsDir } from "./pluginCatalog.ts";
import { settingsEnv } from "./pluginEnv.ts";
import { PluginRegistry } from "./pluginRegistry.ts";
import { withPluginEnv, writeFakePlugin } from "./sourcePluginTestSupport.ts";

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
