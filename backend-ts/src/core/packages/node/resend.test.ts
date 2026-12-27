import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openHands } from "./hands.ts";
import { startNode } from "./node.ts";
import { Nodes } from "./nodes.ts";

/** 派到别的电脑的活，在路上断了线：没送到的重送，送到过的绝不重干。 */
let root = "", b: Bench | undefined, door: Door | undefined, nodes: Nodes | undefined, token = "";
let far: Awaited<ReturnType<typeof startNode>> | undefined;
const at = (...parts: string[]) => join(root, ...parts);
afterEach(async () => {
  await far?.stop(); door?.close(); nodes?.close(); b?.dispose();
  far = door = nodes = b = undefined; token = "";
  rmSync(root, { recursive: true, force: true });
});
async function until(good: () => boolean, ms = 8000) { for (const end = Date.now() + ms; !good();) { if (Date.now() > end) throw new Error(`等不到：${good}`); await Bun.sleep(15); } }
/** 每次开工记一笔；hold 是一直不做完。 */
const coder = (hold: boolean): Coder => ({ id: "codex", name: "Codex", run({ model, prompt, step }) {
  appendFileSync(at("runs"), `${model}|${prompt.includes("慢活")}\n`);
  step({ said: "改好了" });
  const { promise, resolve } = Promise.withResolvers<void>();
  if (!hold) resolve();
  return { done: promise, async stop() { resolve(); return true; } };
} });
const runs = () => existsSync(at("runs")) ? readFileSync(at("runs"), "utf8").trim().split("\n") : [];
const job = () => b!.core.jobs.row(1);

async function open(hold = false) {
  root = mkdtempSync(join(tmpdir(), "xuanwu-resend-"));
  for (const dir of ["hub", "near", "far/网站", "node"]) mkdirSync(at(dir), { recursive: true });
  const devices = new Devices(at("hub"), { now: () => Date.now() });
  const hands = await openHands({ dir: at("hub"), home: at("near"), now: () => Date.now(), rules: () => ({}), coders: () => [], isolate: () => Promise.resolve(false) });
  nodes = new Nodes({ dir: at("hub"), devices, hands, rules: () => ({}), used: () => undefined, changed: () => undefined });
  b = await bench({ packages: nodes.packages() });
  door = new Door({ core: b.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used: () => undefined, seen: () => undefined, press: { card: () => undefined, cancel: () => undefined, stop: () => Promise.resolve("") }, changed: () => undefined });
  token = devices.add("linux", "node").token;
  door.refresh();
  await connect(hold);
}
async function connect(hold: boolean) {
  far = await startNode({ hub: `http://127.0.0.1:${new URL(door!.url!).port}`, token, dir: at("node"), home: at("far"), coders: () => [coder(hold)], isolate: () => Promise.resolve(false), log: () => undefined });
  await until(() => nodes!.ready("linux"));
}
const send = async () => { b!.core.gate.request("job_code", { project: "~/网站", task: "慢活", machine: "linux", model: "点名的模型" }, await b!.turn("owner", "派一个")); };

test("派活那一刻断了线，那台根本没收到：连回来重送，照原来点名的做完", async () => {
  await open();
  const hub = (nodes as unknown as { hub: { request(...args: unknown[]): Promise<unknown> } }).hub, real = hub.request.bind(hub);
  hub.request = (...args) => {
    if (args[1] !== "core.job") return real(...args);
    hub.request = real;
    nodes!.drop("linux");
    return Promise.reject(new Error("断了"));
  };
  await send();
  await until(() => job()?.state !== "running" && !!job(), 12_000);
  expect(job().state).toBe("done");
  expect(runs()).toEqual(["点名的模型|true"]);
}, 20_000);

test("那台收到过、底账却没了：照实说接不上，不从头再干一遍", async () => {
  await open(true);
  await send();
  await until(() => runs().length === 1 && existsSync(at("node/code/J1.json")));
  await far!.stop();
  rmSync(at("node/code/J1.json"));
  await connect(true);
  await until(() => job().state === "failed");
  expect(job().result).toContain("接不上");
  expect(runs()).toHaveLength(1);
}, 20_000);
