import { describe, expect, test } from "bun:test";
import { ToolInstaller } from "../../integrations/toolInstall/toolInstaller.ts";
import type { NodeAgent } from "../../nodes/agent.ts";
import { nodeHerdrInstallHandlers } from "../../nodes/nodeHerdrInstall.ts";
import { HerdrInstall } from "./herdrInstall.ts";
import { herdrVersion, herdrVersionSupported } from "./herdrVersion.ts";

function setup(options: { path?: string | null; version?: string; after?: { path: string; version: string } } = {}) {
  const state = { path: options.path ?? null, version: options.version ?? "" };
  let runs = 0;
  const installer = new ToolInstaller({
    download: async () => "#!/bin/sh\n",
    run: async () => { runs += 1; Object.assign(state, options.after ?? { path: "/h/.local/bin/herdr", version: "0.9.6" }); return { status: 0, output: "installed" }; }
  });
  const deps = { installer, which: () => state.path, readVersion: () => state.version };
  return { installer, deps, runs: () => runs };
}

describe("herdr one-click install", () => {
  test("version gate", () => {
    expect(["0.9.4", "0.8.9", ""].map(herdrVersionSupported)).toEqual([false, false, false]);
    expect(["0.9.5", "0.10.0", "1.0.0"].map(herdrVersionSupported)).toEqual([true, true, true]);
    expect(herdrVersion("herdr 0.9.5 (abc)")).toBe("0.9.5");
  });

  test("installs when missing, then re-detects Claude; refuses when nothing needs installing", async () => {
    const h = setup();
    let refreshed = 0;
    const herdr = new HerdrInstall(async () => { refreshed += 1; }, h.deps);
    expect(herdr.status()).toEqual({ needed: true, install: null });
    expect(herdr.start().install).toMatchObject({ bin: "herdr", state: "running" });
    await h.installer.settle();
    expect(herdr.status()).toMatchObject({ needed: false, install: { state: "succeeded", version: "0.9.6" } });
    expect(refreshed).toBe(1);
    expect(() => herdr.start()).toThrow("已经装好");
    expect(h.runs()).toBe(1);
  });

  test("an old version from another package manager is not overwritten", () => {
    const herdr = new HerdrInstall(async () => {}, setup({ path: "/opt/homebrew/bin/herdr", version: "0.9.1" }).deps);
    expect(herdr.status().needed).toBe(false);
  });

  test("fails when another old herdr still comes first on PATH", async () => {
    const h = setup({ after: { path: "/usr/bin/herdr", version: "0.9.1" } });
    const herdr = new HerdrInstall(async () => {}, h.deps);
    herdr.start();
    await h.installer.settle();
    expect(herdr.status().install).toMatchObject({ state: "failed" });
    expect(herdr.status().install!.output).toContain("/usr/bin/herdr");
  });

  test("a node installs locally and re-announces itself to the hub once ready", async () => {
    const h = setup();
    const order: string[] = [];
    const handlers = nodeHerdrInstallHandlers(async () => { order.push("refresh"); }, (done) => new HerdrInstall(done, h.deps));
    const agent = { refreshInfo: async () => { order.push("hello"); } } as unknown as NodeAgent;
    expect(await handlers["provider.herdr_install_status"]!({}, agent)).toMatchObject({ needed: true });
    expect(await handlers["provider.herdr_install"]!({}, agent)).toMatchObject({ install: { state: "running" } });
    await h.installer.settle();
    expect(order).toEqual(["refresh", "hello"]);
    expect(await handlers["provider.herdr_install_status"]!({}, agent)).toMatchObject({ needed: false, install: { state: "succeeded" } });
  });
});
