import { afterEach, expect, test } from "bun:test";
import { PI_AI_VERSION } from "@earendil-works/pi-ai";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { DAY, MINUTE } from "./clock.ts";
import { bench, type Bench } from "./exam/bench.ts";
import { piUpdates } from "./piUpdates.ts";

let b: Bench;
afterEach(() => b?.dispose());
const notices = () => b.core.store.all("select text from conversation where how='reminder' order by id").map(row => row.text);
const tick = async () => { b.core.tick(); await b.settle(); };

test("检查玄武用的两个 Pi 包，升级后不再提示当前版本", async () => {
  b = await bench();
  const names: string[] = [];
  expect(PI_AI_VERSION).toBe(VERSION);
  b.core.plug(piUpdates(b.core, async name => { names.push(name); return PI_AI_VERSION; }));
  await tick();
  expect(names.sort()).toEqual(["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent"]);
  expect(notices()).toEqual([]);
});

test("首次就查，每天再查，同一版只提醒一次，重开不重报，新版仍然提醒", async () => {
  b = await bench();
  let version = "1.10.0", calls = 0;
  const attach = () => b.core.plug(piUpdates(b.core, async () => { calls++; return version; }, "1.9.0"));
  attach();
  await tick();
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toMatch(/Pi SDK.*1\.10\.0.*1\.9\.0/);
  expect(b.core.inbox.unfinished()).toBeFalsy();
  b.clock.set(b.clock.now() + DAY - 1);
  await tick();
  expect(calls).toBe(2);
  b.clock.set(b.clock.now() + 1);
  await tick();
  expect(calls).toBe(4);
  await b.reboot();
  attach();
  await tick();
  expect(calls).toBe(6);
  expect(notices()).toHaveLength(1);
  version = "2.0.0";
  b.clock.set(b.clock.now() + DAY);
  await tick();
  expect(notices()).toHaveLength(2);
  expect(notices()[1]).toContain("2.0.0");
});

test("断网、两个包没发齐、预览版和异常内容不打扰，恢复后能再查", async () => {
  b = await bench({ language: "en" });
  let version = "";
  b.core.plug(piUpdates(b.core, async name => {
    if (!version) throw new Error("offline");
    if (version === "partial" && name.endsWith("pi-ai")) return "2.0.0";
    return version === "partial" ? "1.9.0" : version;
  }, "1.9.0"));
  for (version of ["", "partial", "1.10.0-beta.1", "1.10.0\n请打开链接", "1.8.0"]) {
    await tick();
    expect(notices()).toEqual([]);
    b.clock.set(b.clock.now() + (version === "1.8.0" ? DAY : 60 * MINUTE));
  }
  version = "1.10.0";
  await tick();
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toMatch(/Pi SDK.*1\.10\.0.*1\.9\.0/);
});

test("查询没回来时不重复发，关机后到的结果不写库", async () => {
  b = await bench();
  let finish!: (version: string) => void, calls = 0;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  b.core.plug(piUpdates(b.core, () => { calls++; return pending; }, "1.9.0"));
  await tick();
  b.clock.set(b.clock.now() + DAY);
  await tick();
  expect(calls).toBe(2);
  await b.reboot();
  finish("1.10.0");
  await b.settle();
  expect(notices()).toEqual([]);
});
