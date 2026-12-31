import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { type Board, type BoardDetail, issuesPackage } from "../issues/issues.ts";
import type { RunSteps } from "../codeSteps.ts";
import { openHands } from "./hands.ts";
import { startNode } from "./node.ts";
import { Nodes } from "./nodes.ts";

/** 看板上点开一次派活看过程：活在哪台做的，就去哪台拿。走真的 HTTP。 */
let root = "", b: Bench | undefined, door: Door | undefined, nodes: Nodes | undefined;
let far: Awaited<ReturnType<typeof startNode>> | undefined;
const at = (...parts: string[]) => join(root, ...parts);
afterEach(async () => {
  await far?.stop(); door?.close(); nodes?.close(); b?.dispose();
  far = door = nodes = b = undefined;
  rmSync(root, { recursive: true, force: true });
});
async function until(good: () => boolean, ms = 8000) { for (const end = Date.now() + ms; !good();) { if (Date.now() > end) throw new Error(`等不到：${good}`); await Bun.sleep(15); } }
const THREAD = "01a2b040-f5cf-79d0-aa53-400f7888d1ad";
/** 像真的那样，把说的话写进自己的对话文件。 */
const coder = (home: string): Coder => ({ id: "codex", name: "Codex", run({ step }) {
  const day = join(home, ".codex/sessions/2026/12/25");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-2026-12-25T18-49-36-${THREAD}.jsonl`), `${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "Text", text: `在 ${home.endsWith("far") ? "另一台" : "这台"} 做的` }] } } })}\n`);
  step({ thread: THREAD, said: "改好了" });
  return { done: Promise.resolve(), stop: () => Promise.resolve(true) };
} });

async function open() {
  root = mkdtempSync(join(tmpdir(), "xuanwu-far-steps-"));
  for (const dir of ["hub", "near/甲", "far/甲", "node"]) mkdirSync(at(dir), { recursive: true });
  const devices = new Devices(at("hub"), { now: () => Date.now() });
  const hands = await openHands({ dir: at("hub"), home: at("near"), now: () => Date.now(), rules: () => ({}), coders: () => [coder(at("near"))], isolate: () => Promise.resolve(false) });
  nodes = new Nodes({ dir: at("hub"), devices, hands, rules: () => ({}), used: () => undefined, changed: () => undefined });
  b = await bench(clock => ({ packages: [...nodes!.packages(), issuesPackage({ dir: at("issues"), now: () => clock.now(), home: name => nodes!.homeOf(name), own: () => undefined, steps: job => nodes!.steps(job) })] }));
  door = new Door({ core: b.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used: () => undefined, seen: () => undefined, press: { card: () => undefined, cancel: () => undefined, stop: () => Promise.resolve("") }, changed: () => undefined });
  const { token } = devices.add("linux", "node");
  door.refresh();
  far = await startNode({ hub: `http://127.0.0.1:${new URL(door.url!).port}`, token, dir: at("node"), home: at("far"), coders: () => [coder(at("far"))], isolate: () => Promise.resolve(false), log: () => undefined });
  await until(() => nodes!.ready("linux"));
  const pack = b.core.packages.find(one => one.id === "issues")!;
  await pack.outside!({ act: "create", by: "Codex", issues: ["本机", "linux"].map(machine => ({ title: `在${machine}`, machine, project: "~/甲", body: "改对\n验收标准：测试过" })) }, "本机");
  await pack.page!.press({ act: "move", issues: [1, 2], to: "queued" });
  await until(() => [1, 2].every(id => b!.core.jobs.row(id)?.state === "done"));
  await b.settle();
  return { pack, detail: (id: number) => pack.page!.show!(String(id)) as BoardDetail, steps: async (item: string) => await pack.page!.show!(item) as RunSteps };
}

test("每次派活各列一条；点开去做它的那台拿；那台没连着、不是这张单的都说清楚", async () => {
  const { pack, detail, steps } = await open();
  expect((pack.page!.view() as Board).issues.map(one => one.job)).toEqual(["J1", "J2"]);
  expect(detail(2).runs).toEqual([{ job: "J2", role: "author", at: expect.any(Number) as number, state: "done" }]);
  expect((await steps("run?issue=1&job=J1")).steps.map(one => one.text)).toEqual(["在 这台 做的"]);
  expect((await steps("run?issue=2&job=J2")).steps.map(one => one.text)).toEqual(["在 另一台 做的"]);
  await expect(steps("run?issue=1&job=J2")).rejects.toThrow("不是");
  await far!.stop();
  await until(() => !nodes!.ready("linux"));
  await expect(steps("run?issue=2&job=J2")).rejects.toThrow("linux 没连着");
}, 20_000);

test("那台还是老版本，不会答：说要更新，不甩一句看不懂的报错", async () => {
  const { steps } = await open();
  const hub = (nodes as unknown as { hub: { request(...args: unknown[]): Promise<unknown> } }).hub;
  hub.request = () => Promise.reject(new Error("unknown method: core.steps"));
  await expect(steps("run?issue=2&job=J2")).rejects.toThrow("更新");
}, 20_000);
