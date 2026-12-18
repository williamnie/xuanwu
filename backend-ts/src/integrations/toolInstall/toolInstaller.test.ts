import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateConnectorManifestV1 } from "../../pi/intake/connectorManifestV1.ts";
import { ensureUserBinOnPath, userLocalDir, whichOnPath } from "../../util/userBin.ts";
import { PluginCatalog, officialPluginsDir } from "../sourcePlugins/pluginCatalog.ts";
import { cliInstallPlan, cliInstallSupport } from "../sourcePlugins/pluginCliInstall.ts";
import { upgradeCommandFor } from "../sourcePlugins/cliUpgradeCommand.ts";
import { ToolInstaller, downloadScript, type ToolCommandResult, type ToolInstallRequest } from "./toolInstaller.ts";

// 一键安装：命令、下载都用构造结果，不联网、不真的装东西。
type Call = { argv: string[]; env: Record<string, string>; script: string; cwd: string };

function harness(result: ToolCommandResult = { status: 0, output: "ok" }, npm: string | null = "/usr/bin/npm") {
  const calls: Call[] = [];
  const installer = new ToolInstaller({
    run: async (argv, env, cwd) => {
      calls.push({ argv, env, cwd, script: argv[0] === "/bin/sh" ? readFileSync(argv[1]!, "utf8") : "" });
      return result;
    },
    download: async (url) => `#!/bin/sh\n# ${url}\n`,
    which: () => npm,
    now: () => new Date("2026-12-17T08:00:00.000Z")
  });
  return { installer, calls };
}

const NPM: ToolInstallRequest = { bin: "lark-cli", plan: { method: "npm", package: "@larksuite/cli" }, verify: () => ({ version: "1.0.101", reason: "" }) };

describe("tool installer", () => {
  test("npm packages go to the user's own directory, never the system prefix", async () => {
    const h = harness();
    let refreshed = 0;
    const started = h.installer.start({ ...NPM, onInstalled: async () => { refreshed += 1; } });
    expect(started.state).toBe("running");
    expect(h.installer.start(NPM)).toBe(started);
    await h.installer.settle();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.argv).toEqual(["/usr/bin/npm", "install", "-g", "--prefix", userLocalDir(), "--no-fund", "--no-audit", "--allow-scripts=@larksuite/cli", "@larksuite/cli@latest"]);
    expect(h.installer.get("lark-cli")).toMatchObject({ state: "succeeded", version: "1.0.101", method: "npm" });
    expect(refreshed).toBe(1);
  });

  test("scripts are downloaded in full, run with only allowlisted variables and cleaned up", async () => {
    const h = harness({ status: 0, output: "\u001b[32m 10%\r100%\u001b[0m\ndone" });
    process.env.XUANWU_AUTH_TOKEN_TEST = "must-not-leak";
    h.installer.start({ bin: "dws", plan: { method: "script", url: "https://example.test/install.sh", env: { DWS_NO_SKILLS: "1" } }, verify: () => ({ version: "1.0.0", reason: "" }) });
    await h.installer.settle();
    delete process.env.XUANWU_AUTH_TOKEN_TEST;
    const call = h.calls[0]!;
    expect(call.script).toContain("https://example.test/install.sh");
    expect(call.env.DWS_NO_SKILLS).toBe("1");
    expect(Object.keys(call.env).filter((key) => key.startsWith("XUANWU"))).toEqual([]);
    expect(existsSync(call.cwd)).toBe(false);
    const output = h.installer.get("dws")!.output;
    expect(output).toContain("100%\ndone");
    expect(output).not.toContain(" 10%");
    expect(output).not.toContain("\u001b");
  });

  test("a failing command, missing npm or a program that still cannot run is a failure and can be retried", async () => {
    const failing = harness({ status: 1, output: "EACCES" });
    let refreshed = 0;
    failing.installer.start({ ...NPM, onInstalled: async () => { refreshed += 1; } });
    await failing.installer.settle();
    expect(failing.installer.get("lark-cli")!.state).toBe("failed");
    expect(failing.installer.get("lark-cli")!.output).toContain("退出码 1");
    expect(failing.installer.start(NPM).state).toBe("running");
    await failing.installer.settle();

    const noNpm = harness(undefined, null);
    noNpm.installer.start(NPM);
    await noNpm.installer.settle();
    expect(noNpm.calls).toEqual([]);
    expect(noNpm.installer.get("lark-cli")!.output).toContain("Node.js");

    const unusable = harness();
    unusable.installer.start({ ...NPM, verify: () => ({ version: "", reason: "找不到 lark-cli" }), onInstalled: async () => { refreshed += 1; } });
    await unusable.installer.settle();
    expect(unusable.installer.get("lark-cli")).toMatchObject({ state: "failed" });
    expect(refreshed).toBe(0);
  });

  test("a download that is not a script is refused", async () => {
    const reply = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await downloadScript("https://example.test/i.sh", reply("#!/bin/sh\n"))).toBe("#!/bin/sh\n");
    await expect(downloadScript("https://example.test/i.sh", reply("<html>"))).rejects.toThrow("不是安装脚本");
    await expect(downloadScript("https://example.test/i.sh", reply("no", 404))).rejects.toThrow("404");
  });
});

describe("plugin CLI install declarations", () => {
  const requirement = (id: string) => new PluginCatalog([{ dir: officialPluginsDir(), origin: "catalog" }]).get(id)!.manifest.requires![0]!;

  test("DingTalk uses the official script without touching agent skills, Feishu uses npm", () => {
    expect(cliInstallPlan(requirement("dingtalk"))).toMatchObject({ method: "script", env: { DWS_NO_SKILLS: "1" } });
    expect(cliInstallPlan(requirement("feishu-user"))).toEqual({ method: "npm", package: "@larksuite/cli" });
    expect(cliInstallSupport(requirement("dingtalk"), () => null)).toBe("ready");
    expect(cliInstallSupport(requirement("feishu-user"), () => null)).toBe("needs_npm");
    expect(cliInstallSupport({ bin: "x" }, () => "/x")).toBe("");
  });

  test("manifests may only declare an npm package or an https script", () => {
    const issues = (install: unknown) => validateConnectorManifestV1({
      manifest_version: "pi-cli-connector.v1", id: "demo", name: "demo", kind: "cli", commands: [], requires: [{ bin: "x", install }]
    }).filter((issue) => issue.path.startsWith("requires"));
    expect(issues({ npm: "@a/b" })).toEqual([]);
    expect(issues({ script: "https://a.test/i.sh", env: { A_B: "1" } })).toEqual([]);
    for (const bad of [{}, { npm: "a", script: "https://a.test" }, { npm: "a; rm -rf" }, { script: "http://a.test/i.sh" }, { script: "https://a.test", env: { PATH: "/x" } }, { npm: "a", env: { A: "1" } }]) {
      expect(issues(bad).length).toBeGreaterThan(0);
    }
  });

  test("upgrading a CLI installed this way stays in the same prefix", () => {
    const local = userLocalDir();
    const which = () => "/usr/bin/npm";
    expect(upgradeCommandFor({ npm: "@larksuite/cli" }, `${local}/lib/node_modules/@larksuite/cli/scripts/run.js`, which)!.command.args)
      .toEqual(["install", "-g", "--prefix", local, "@larksuite/cli@latest"]);
    expect(upgradeCommandFor({ npm: "@larksuite/cli" }, "/usr/lib/node_modules/@larksuite/cli/scripts/run.js", which)!.command.args)
      .toEqual(["install", "-g", "@larksuite/cli@latest"]);
  });
});

test("~/.local/bin is appended to the service PATH once, after existing entries", () => {
  const env: Record<string, string | undefined> = { HOME: "/home/u", PATH: "/usr/bin:/bin" };
  ensureUserBinOnPath(env);
  ensureUserBinOnPath(env);
  expect(env.PATH).toBe("/usr/bin:/bin:/home/u/.local/bin");
});

test("a tool installed after startup is found through the extended PATH", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-userbin-"));
  try {
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const env: Record<string, string | undefined> = { HOME: home, PATH: "/usr/bin" };
    ensureUserBinOnPath(env);
    expect(whichOnPath("xw-late-tool", env)).toBeNull();
    writeFileSync(join(bin, "xw-late-tool"), "#!/bin/sh\n");
    chmodSync(join(bin, "xw-late-tool"), 0o755);
    expect(whichOnPath("xw-late-tool", env)).toBe(join(bin, "xw-late-tool"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
