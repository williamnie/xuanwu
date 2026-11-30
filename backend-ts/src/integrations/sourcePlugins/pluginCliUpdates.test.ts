import { describe, expect, test } from "bun:test";
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import {
  CliUpdateChecker, CliUpdateError, cliTargets, compareVersions, fetchNpmLatest, parseVersion,
  type CliUpdateCheckerOptions, type CliUpdateStatus
} from "./pluginCliUpdates.ts";
import type { PluginCommandResult } from "./pluginEnv.ts";
import { cliUpdateNoticeText } from "./cliUpdateNotice.ts";

// 依赖程序新版本检测：全部用构造的命令结果，不联网、不跑真实 CLI。
function fakePlugin(update: Record<string, unknown>, bin = "fake-cli"): CatalogPlugin {
  return {
    id: "demo", version: "1.0.0", origin: "catalog", dir: "/tmp/none",
    manifest: {
      manifest_version: "pi-cli-connector.v1", id: "demo", name: "演示", kind: "cli",
      requires: [{ bin, check: { executable: bin, args: ["version"] }, update: update as never }],
      source: { mode: "stream", command: { executable: "bun", args: ["run.ts"] } } as never
    }
  } as CatalogPlugin;
}

type Harness = {
  checker: CliUpdateChecker;
  notices: CliUpdateStatus[];
  restarts: string[][];
  audits: Array<{ id: string; action: string; payload: Record<string, unknown> }>;
  commands: CliCommandTemplate[];
  state: { current: string; latest: string; upgradeStatus: number; bumpTo: string };
};

function harness(options: { update?: Record<string, unknown>; real?: string; enabled?: boolean; which?: Record<string, string> } = {}): Harness {
  const plugin = fakePlugin(options.update ?? { npm: "fake-cli", brew: "fake-cli", self: { executable: "fake-cli", args: ["upgrade", "-y"] } });
  const state = { current: "1.0.69", latest: "1.0.70", upgradeStatus: 0, bumpTo: "1.0.70" };
  const notices: CliUpdateStatus[] = [];
  const restarts: string[][] = [];
  const audits: Harness["audits"] = [];
  const commands: CliCommandTemplate[] = [];
  const run = async (_plugin: CatalogPlugin, command: CliCommandTemplate): Promise<PluginCommandResult> => {
    commands.push(command);
    if (command.args?.[0] === "version") return { status: 0, stdout: `fake-cli version v${state.current}\nA new version ${state.latest} is available\n`, stderr: "" };
    if (state.upgradeStatus === 0) state.current = state.bumpTo;
    return { status: state.upgradeStatus, stdout: "upgrading…\u001b[32m done\u001b[0m", stderr: "" };
  };
  const which = options.which ?? { npm: "/usr/local/bin/npm", brew: "/opt/homebrew/bin/brew" };
  const opts: CliUpdateCheckerOptions = {
    targets: () => cliTargets([{ id: "demo", enabled: options.enabled ?? true, plugin }]),
    notify: (status) => { notices.push(status); return "app_delivered"; },
    restart: async (ids) => { restarts.push(ids); },
    audit: (id, action, payload) => audits.push({ id, action, payload }),
    fetchLatest: async () => state.latest,
    run,
    resolveBin: () => options.real ?? "/home/u/.local/bin/fake-cli",
    which: (bin) => which[bin] ?? null,
    intervalMs: 0,
    now: () => new Date("2026-11-29T08:00:00.000Z")
  };
  return { checker: new CliUpdateChecker(opts), notices, restarts, audits, commands, state };
}

describe("version parsing", () => {
  test("takes the first version in the output, with or without v", () => {
    expect(parseVersion("dws version v1.0.69 (abc123)\nnew version 1.0.70 available")).toBe("1.0.69");
    expect(parseVersion("lark-cli version 1.0.99")).toBe("1.0.99");
    expect(parseVersion("1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(parseVersion("built with go1.26.1 on 2026.11.2")).toBe("");
    expect(parseVersion("no version here")).toBe("");
    expect(parseVersion("You are on version 1.0.69.")).toBe("1.0.69");
    expect(parseVersion("dws v1.0.70-beta.1.")).toBe("1.0.70-beta.1");
  });

  test("compares semver with prerelease below the release", () => {
    expect(compareVersions("1.0.70", "1.0.69")).toBe(1);
    expect(compareVersions("1.0.100", "1.0.99")).toBe(1);
    expect(compareVersions("1.0.70", "1.0.70")).toBe(0);
    expect(compareVersions("1.0.70-beta.1", "1.0.70")).toBe(-1);
    expect(compareVersions("1.0.70", "1.0.70-beta.1")).toBe(1);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
  });

  test("reads latest from the npm registry and encodes scoped names", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ name: "@larksuite/cli", version: "1.0.100" }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchNpmLatest("@larksuite/cli", fake)).toBe("1.0.100");
    expect(urls).toEqual(["https://registry.npmjs.org/@larksuite%2Fcli/latest"]);
    const failing = (async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    await expect(fetchNpmLatest("x", failing)).rejects.toThrow("503");
  });
});

describe("checking", () => {
  test("finds a newer version and notifies once per version", async () => {
    const h = harness();
    const [status] = await h.checker.checkAll({ notify: true });
    expect(status).toMatchObject({ bin: "fake-cli", package: "fake-cli", current: "1.0.69", latest: "1.0.70", available: true, method: "self", error: "" });
    await h.checker.checkAll({ notify: true });
    expect(h.notices.map((item) => item.latest)).toEqual(["1.0.70"]);
    h.state.latest = "1.0.71";
    await h.checker.checkAll({ notify: true });
    expect(h.notices.map((item) => item.latest)).toEqual(["1.0.70", "1.0.71"]);
    expect(h.checker.status("fake-cli")?.latest).toBe("1.0.71");
  });

  test("does not notify when up to date, for disabled plugins, or for page-triggered checks", async () => {
    const upToDate = harness();
    upToDate.state.latest = "1.0.69";
    expect((await upToDate.checker.checkAll({ notify: true }))[0]!.available).toBe(false);
    expect(upToDate.notices).toEqual([]);

    const disabled = harness({ enabled: false });
    expect((await disabled.checker.checkAll({ notify: true }))[0]!.available).toBe(true);
    expect(disabled.notices).toEqual([]);

    const page = harness();
    await page.checker.checkAll({ bins: ["fake-cli"] });
    expect(page.notices).toEqual([]);
  });

  test("records errors instead of throwing when the registry or the CLI fails", async () => {
    const h = harness();
    const checker = new CliUpdateChecker({
      targets: () => cliTargets([{ id: "demo", enabled: true, plugin: fakePlugin({ npm: "fake-cli" }) }]),
      fetchLatest: async () => { throw new Error("offline"); },
      run: async () => ({ status: null, stdout: "", stderr: "", error: "spawn fake-cli ENOENT" }),
      resolveBin: () => "", which: () => null, intervalMs: 0
    });
    const [status] = await checker.checkAll({ notify: true });
    expect(status).toMatchObject({ current: "", latest: "", available: false, method: "manual" });
    expect(status!.error).toContain("ENOENT");
    expect(status!.error).toContain("offline");
    expect(h.notices).toEqual([]);
  });

  test("notice text names the program, both versions and where to upgrade", () => {
    const text = cliUpdateNoticeText({ bin: "dws", package: "dingtalk-workspace-cli", current: "1.0.69", latest: "1.0.70", available: true, method: "npm", checked_at: "", error: "" }, ["钉钉"]);
    expect(text).toContain("钉钉用的 dws 有新版本 1.0.70");
    expect(text).toContain("1.0.69");
    expect(text).toContain("设置 → 来源插件");
    expect(cliUpdateNoticeText({ bin: "x", package: "x", current: "1", latest: "2", available: true, method: "manual", checked_at: "", error: "" }, [])).toContain("手动升级");
  });
});

describe("upgrade command by install location", () => {
  test("npm global install uses npm install -g", () => {
    const h = harness({ real: "/opt/homebrew/lib/node_modules/fake-cli/bin/fake-cli.js" });
    expect(h.checker.upgradeCommand(h.checker["targetsByBin"]().get("fake-cli")!)).toEqual({
      method: "npm", command: { executable: "/usr/local/bin/npm", args: ["install", "-g", "fake-cli@latest"] }
    });
  });

  test("scoped npm packages match their node_modules path", () => {
    const h = harness({ update: { npm: "@larksuite/cli" }, real: "/usr/local/lib/node_modules/@larksuite/cli/scripts/run.js" });
    expect(h.checker.upgradeCommand(h.checker["targetsByBin"]().get("fake-cli")!)?.command.args).toEqual(["install", "-g", "@larksuite/cli@latest"]);
  });

  test("a standalone binary under /opt/homebrew/bin is not treated as a brew formula", () => {
    const h = harness({ real: "/opt/homebrew/bin/fake-cli" });
    expect(h.checker.upgradeCommand(h.checker["targetsByBin"]().get("fake-cli")!)?.method).toBe("self");
  });

  test("Homebrew Cellar uses brew upgrade", () => {
    const h = harness({ real: "/opt/homebrew/Cellar/fake-cli/1.0.69/bin/fake-cli" });
    expect(h.checker.upgradeCommand(h.checker["targetsByBin"]().get("fake-cli")!)).toEqual({
      method: "brew", command: { executable: "/opt/homebrew/bin/brew", args: ["upgrade", "fake-cli"] }
    });
  });

  test("standalone binaries use the CLI's own upgrade, otherwise manual", () => {
    const self = harness();
    expect(self.checker.upgradeCommand(self.checker["targetsByBin"]().get("fake-cli")!)?.method).toBe("self");
    const manual = harness({ update: { npm: "fake-cli" } });
    expect(manual.checker.upgradeCommand(manual.checker["targetsByBin"]().get("fake-cli")!)).toBeNull();
    expect(() => manual.checker.startUpgrade("fake-cli", "operator")).toThrow(CliUpdateError);
  });

  test("npm install without npm on PATH falls back to the self command", () => {
    const h = harness({ real: "/x/lib/node_modules/fake-cli/bin/x.js", which: {} });
    expect(h.checker.upgradeCommand(h.checker["targetsByBin"]().get("fake-cli")!)?.method).toBe("self");
  });
});

describe("upgrading", () => {
  test("runs the command, re-checks the version, restarts plugins and audits", async () => {
    const h = harness();
    await h.checker.checkAll();
    const started = h.checker.startUpgrade("fake-cli", "operator");
    expect(started).toMatchObject({ state: "running", method: "self", from: "1.0.69" });
    expect(h.checker.startUpgrade("fake-cli", "operator")).toBe(started);
    await h.checker.settle();
    const done = h.checker.upgrade("fake-cli")!;
    expect(done).toMatchObject({ state: "succeeded", from: "1.0.69", to: "1.0.70" });
    expect(done.output).toContain("$ fake-cli upgrade -y");
    expect(done.output).toContain("upgrading… done");
    expect(done.output).not.toContain("\u001b");
    expect(h.checker.status("fake-cli")?.available).toBe(false);
    expect(h.restarts).toEqual([["demo"]]);
    expect(h.audits.map((item) => item.action)).toEqual(["cli_upgrade_started", "cli_upgraded"]);
    expect(h.audits[1]!.payload).toMatchObject({ bin: "fake-cli", from: "1.0.69", to: "1.0.70", actor: "operator" });
  });

  test("a failing command or an unchanged version is a failure and does not restart", async () => {
    const failing = harness();
    failing.state.upgradeStatus = 1;
    await failing.checker.checkAll();
    failing.checker.startUpgrade("fake-cli", "operator");
    await failing.checker.settle();
    expect(failing.checker.upgrade("fake-cli")).toMatchObject({ state: "failed", to: "1.0.69" });
    expect(failing.checker.upgrade("fake-cli")!.output).toContain("退出码 1");
    expect(failing.restarts).toEqual([]);

    const unchanged = harness();
    unchanged.state.bumpTo = "1.0.69";
    await unchanged.checker.checkAll();
    unchanged.checker.startUpgrade("fake-cli", "operator");
    await unchanged.checker.settle();
    expect(unchanged.checker.upgrade("fake-cli")).toMatchObject({ state: "failed" });
    expect(unchanged.checker.upgrade("fake-cli")!.output).toContain("版本仍是 1.0.69");
    expect(unchanged.audits.at(-1)!.action).toBe("cli_upgrade_failed");
  });

  test("unknown programs are rejected", () => {
    expect(() => harness().checker.startUpgrade("other", "operator")).toThrow("没有插件依赖 other");
  });
});
