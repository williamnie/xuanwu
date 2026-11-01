/**
 * 来源插件运行时测试夹具：临时数据库、假插件目录（manifest + bun 脚本）、等待工具。
 * 全部是构造数据，不读任何真实渠道数据。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { PluginCatalog } from "./pluginCatalog.ts";
import { PluginRegistry } from "./pluginRegistry.ts";
import { PluginSupervisor, type PluginSupervisorOptions } from "./pluginSupervisor.ts";
import { LocalPluginHost } from "./localPluginHost.ts";

export type PluginTestEnv = {
  root: string;
  db: RunnerDatabase;
  pluginsDir: string;
};

export async function withPluginEnv(run: (env: PluginTestEnv) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-source-plugins-"));
  const db = await openDatabase({ stateDir: join(root, "state") });
  const pluginsDir = join(root, "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  try {
    await run({ root, db, pluginsDir });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
}

/** 写一个假插件：manifest 的 command 为 `bun plugin.ts`。 */
export function writeFakePlugin(
  pluginsDir: string, id: string, script: string, source: Record<string, unknown>, extra: Record<string, unknown> = {}
): string {
  const dir = join(pluginsDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.ts"), script);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    manifest_version: "pi-cli-connector.v1",
    id,
    name: `fake ${id}`,
    kind: "cli",
    version: "1.0.0",
    settings: [{ key: "FAKE_SELF", label: "self", type: "list", role: "self_id", default: ["u-self"] }],
    source: { command: { executable: "bun", args: ["plugin.ts"] }, ...source },
    ...extra
  }));
  return dir;
}

export async function installFake(env: PluginTestEnv, id: string): Promise<PluginRegistry> {
  const registry = new PluginRegistry(env.db, new PluginCatalog([{ dir: env.pluginsDir, origin: "local" }]));
  await registry.install(id);
  return registry;
}

export function fakeSupervisor(env: PluginTestEnv, registry: PluginRegistry, id: string, options: Partial<PluginSupervisorOptions> = {}): PluginSupervisor {
  return new PluginSupervisor({
    db: env.db, registry, instanceId: id, plugin: registry.catalog.get(id)!, host: new LocalPluginHost(), ...options
  });
}

export function eventLine(id: string, overrides: Partial<SourceEventLine> & Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "event",
    id,
    occurred_at: "2026-10-30T08:00:00.000Z",
    chat: { key: "chat-a", type: "direct", label: "A" },
    sender: { key: "u-a", name: "A" },
    is_self: false,
    text: `text ${id}`,
    reply_target: { to: "u-a" },
    ...overrides
  };
}

/** 插件脚本里输出若干行的片段。 */
export function printLines(lines: unknown[]): string {
  return lines.map((line) => `console.log(${JSON.stringify(typeof line === "string" ? line : JSON.stringify(line))});`).join("\n");
}

export const SLEEP_FOREVER = "setInterval(() => {}, 1000);";

export async function waitFor(condition: () => boolean, timeoutMs = 5000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(20);
  }
}

export function countRows(db: RunnerDatabase, sql: string, ...params: Array<string | number>): number {
  return db.sqlite.query<{ n: number }, Array<string | number>>(sql).get(...params)?.n ?? 0;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
