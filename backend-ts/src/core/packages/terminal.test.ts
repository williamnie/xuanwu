import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { RealClock } from "../clock.ts";
import { Core } from "../core.ts";
import { type Bench, bench } from "../exam/bench.ts";
import { fauxBrain } from "../exam/faux.ts";
import type { Turn } from "../turn.ts";
import { shellPackage } from "./shell.ts";

/**
 * 真终端的考题。主人 2026-12-25 定的：命令在他的电脑上跑，能联网，用他装好、登录好的程序；
 * 每条命令自己带级别，看和改当场拿到结果，发和撤不回照旧过关口。
 */
let root = "", b: Bench | undefined, core: Core | undefined;
afterEach(() => { b?.dispose(); b = undefined; core?.close(); core = undefined; if (root) rmSync(root, { recursive: true, force: true }); root = ""; });
const at = (...parts: string[]) => join(root, ...parts);
const alive = (mark: string) => Bun.spawnSync(["pgrep", "-f", mark]).stdout.toString().trim().split("\n").filter(Boolean).length;

/** 主人的电脑：主目录里有个登录过的程序。 */
async function shell(more: { seconds?: number } = {}) {
  root = mkdtempSync(join(tmpdir(), "xuanwu-term-"));
  mkdirSync(at("bin"));
  writeFileSync(at("bin/mycli"), "#!/bin/bash\necho \"mycli 已登录 $MY_LOGIN $*\"\n");
  chmodSync(at("bin/mycli"), 0o755);
  return await shellPackage({ work: at("work"), skills: at("skills"), limits: { seconds: more.seconds ?? 20 }, env: () => Promise.resolve({ PATH: `${at("bin")}:/usr/bin:/bin`, HOME: root, MY_LOGIN: "小北", XUANWU_SECRET: "不该看到的" }), isolate: () => Promise.resolve(false) });
}
async function setup(more: { seconds?: number } = {}) { b = await bench({ packages: [await shell(more)] }); return b; }
const look = (command: string) => ({ command, level: "look", what: "看一下" });
const change = (command: string, what = "改一下") => ({ command, level: "change", what });
const act = async (turn: Turn, args: Record<string, unknown>) => (await b!.core.gate.act("run_command", args, turn)).text;
const letters = () => b!.core.store.all("select body from inbox where who='result'").map(row => row.body as string);
async function until(good: () => boolean, seconds = 8) { for (const end = Date.now() + seconds * 1000; !good();) { if (Date.now() > end) throw new Error(`等不到：${good}`); await Bun.sleep(20); } }

test("用得到主人装好、登录好的程序，能联网；玄武自己的环境变量不带进去", async () => {
  const pack = await shell();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("网上的字") });
  try {
    const { text } = await pack.actions[0].run(look(`mycli 列表; curl -s http://127.0.0.1:${server.port}/; echo; env; pwd`), "");
    expect(text).toContain("mycli 已登录 小北 列表");
    expect(text).toContain("网上的字");
    expect(text).toContain(at("work"));
    expect(text).not.toContain("不该看到的");
  } finally { void server.stop(true); }
});

test("级别跟着这一次的命令走：看和改直接做，发和撤不回过关口", async () => {
  await setup();
  const cases = [
    ["owner", false, "change", "做了"], ["owner", false, "irreversible", "counting"], ["owner", false, "send", "card"],
    ["self", true, "change", "做了"], ["self", true, "irreversible", "card"], ["self", true, "send", "card"],
    ["other", false, "change", "card"], ["other", false, "irreversible", "card"], ["other", false, "send", "card"],
  ] as const;
  for (const [i, [from, followsUp, level, want]] of cases.entries()) {
    const turn = await b!.turn(from, "办吧", { followsUp });
    await act(turn, { command: `echo x > ${at(`f${i}`)}`, level, what: `第 ${i} 件` });
    const state = b!.core.store.get("select state from grants order by id desc")!.state;
    expect(`${from} ${level} ${existsSync(at(`f${i}`)) ? "做了" : state}`).toBe(`${from} ${level} ${want}`);
  }
});

test("改的当场拿到结果，不另外来信；改完再跑一遍一样的也行", async () => {
  await setup();
  const turn = await b!.turn("owner", "把测试修好");
  expect(await act(turn, change("echo 第一次 >> log; wc -l < log; exit 3"))).toMatch(/1[\s\S]*退出码 3/);
  expect(await act(turn, change("echo 第一次 >> log; wc -l < log; exit 3"))).toMatch(/2[\s\S]*退出码 3/);
  expect(letters()).toEqual([]);
  expect(b!.core.store.all("select state from grants").map(row => row.state)).toEqual(["failed", "failed"]);
});

test("同一封信断了重来：已经改过的不再改一遍，告诉它上次的结果", async () => {
  await setup();
  const turn = await b!.turn("owner", "记一笔");
  await act(turn, change("echo 一笔 >> log; echo 记好了"));
  const again = { ...turn, id: b!.core.journal.newTurn("重来") };
  b!.core.loop.current = again;
  expect(await act(again, change("echo 一笔 >> log; echo 记好了"))).toContain("记好了");
  expect(readFileSync(at("work/log"), "utf8")).toBe("一笔\n");
});

test("发话要写原文：主人说过的字留 10 秒，没看过的出卡，没写原文也出卡", async () => {
  await setup();
  const turn = await b!.turn("owner", "跟小林说：明天十点开会");
  const send = (more: object, n: number) => act(turn, { command: `echo ${n}`, level: "send", what: `发给小林 ${n}`, ...more });
  await send({ says: "明天十点开会" }, 1); await send({ says: "会议改到后天" }, 2); await send({}, 3);
  expect(b!.core.store.all("select state from grants order by id").map(row => row.state)).toEqual(["counting", "card", "card"]);
});

test("跑久了不杀，转成后台的活，做完来信；叫停连躲到后台的一起停", async () => {
  await setup({ seconds: 0.5 });
  let turn = await b!.turn("owner", "装一下");
  expect(await act(turn, change("echo 开始; sleep 1.2; echo 装好了; exit 0", "装依赖"))).toMatch(/开始[\s\S]*J1/);
  expect(letters()).toEqual([]);
  await until(() => letters().length === 1);
  expect(letters()[0]).toMatch(/装依赖[\s\S]*装好了/);
  turn = await b!.turn("owner", "再来");
  await act(turn, change("(setsid nohup sleep 87651 >/dev/null 2>&1 &); sleep 87651", "等很久"));
  expect(alive("sleep 87651")).toBeGreaterThan(1);
  expect(await b!.core.stop(["J2"], "主人叫停")).toContain("J2 停了");
  expect(alive("sleep 87651")).toBe(0);
});

test("只看的命令跑久了也一样转后台", async () => {
  const faux = await fauxBrain([say([call("run_command", look("sleep 1; echo 看完了"))], { stopReason: "toolUse" }), say("在看"), say("知道了")]);
  core = new Core({ dir: mkdtempSync(join(tmpdir(), "xuanwu-term-core-")), clock: new RealClock(), brain: faux.brain, packages: [await shell({ seconds: 0.3 })], entrance: { show: () => true, presence: () => "" } });
  core.ownerSays("看一下", "网页");
  await until(() => core!.store.all("select body from inbox where who='result'").some(row => /看一下[\s\S]*看完了/.test(row.body)));
  expect(core.store.get("select kind, state from jobs")).toEqual({ kind: "command", state: "done" });
});

test("命令留下的后台服务占着输出，不会把它卡住，也不会被顺手杀掉", async () => {
  await setup();
  const turn = await b!.turn("owner", "起个服务");
  const began = Date.now();
  expect(await act(turn, change("sleep 87652 & echo 起来了"))).toContain("起来了");
  expect(Date.now() - began).toBeLessThan(3000);
  expect(alive("sleep 87652")).toBe(1);
  Bun.spawnSync(["pkill", "-f", "sleep 87652"]);
});

test("正在改的命令，主人按全停马上停，照实说可能做了一半", async () => {
  const faux = await fauxBrain([say([call("run_command", change("echo 一半; sleep 87653"))], { stopReason: "toolUse" }), say("好")]);
  core = new Core({ dir: mkdtempSync(join(tmpdir(), "xuanwu-term-core-")), clock: new RealClock(), brain: faux.brain, packages: [await shell()], entrance: { show: () => true, presence: () => "" } });
  core.ownerSays("做吧", "网页");
  await until(() => alive("sleep 87653") > 0);
  expect(await core.pressStop("all")).toMatch(/A1.*一半/);
  await until(() => alive("sleep 87653") === 0, 4);
  await until(() => core!.gate.row(1).state === "failed", 2);
});

test("长期授权里的 * 不跨过连接符", async () => {
  await setup();
  const { gate } = b!.core;
  let turn = await b!.turn("owner", "张三要跑测试就直接跑");
  gate.draftGrant({ who: ["张三"], action: "run_command", args: { command: "echo 测试 *", level: "change", what: "*" }, times: 9, period: "day", until: "2027-06-30", why: "跑测试" }, turn);
  gate.approve(1);
  turn = await b!.turn("other", "跑下测试");
  expect(await act(turn, change("echo 测试 甲"))).toContain("测试 甲");
  for (const [i, bad] of ["echo 测试 甲; touch bad", "echo 测试 $(touch bad)", "echo 测试 甲\ntouch bad", "echo 测试 甲 && touch bad"].entries()) expect(await act(turn, change(bad, `第 ${i} 种`))).toContain("出了卡");
  expect(existsSync(at("work/bad"))).toBe(false);
});

test("卡点得及时照原样跑；放久了的不照搬，重新看一眼后同一件事只放行一次", async () => {
  await setup();
  const { gate } = b!.core;
  let turn = await b!.turn("other", "帮我点一下");
  await act(turn, change("echo 甲 >> done", "点提交"));
  gate.approve(1);
  await b!.settle(); await until(() => existsSync(at("work/done")));
  await act(turn, change("echo 旧按钮 >> done", "再点一次提交"));
  b!.clock.set(b!.clock.now() + 20 * 60_000);
  gate.approve(2);
  await b!.settle();
  expect(b!.state(2)).toBe("agreed");
  expect(readFileSync(at("work/done"), "utf8")).toBe("甲\n");
  expect(letters().at(-1)).toMatch(/同意[\s\S]*重新看/);
  turn = await b!.turn("self", "接着办", { followsUp: true });
  await act(turn, { command: "echo 新按钮 >> done", level: "irreversible", what: "再点一次提交" });
  expect(readFileSync(at("work/done"), "utf8")).toBe("甲\n"); // 级别变重了，不算同一件
  await act(turn, change("echo 新按钮 >> done", "再点一次提交"));
  expect(readFileSync(at("work/done"), "utf8")).toBe("甲\n新按钮\n");
});

test("输出太长：头尾给它看，全文存成文件说清在哪", async () => {
  const pack = await shell();
  const { text } = await pack.actions[0].run(look("echo 开头; yes 刷屏 | head -c 3000000; echo 结尾"), "");
  expect(text.length).toBeLessThan(30_000);
  expect(text).toMatch(/开头[\s\S]*结尾/);
  const path = /全文在 (\S+)/.exec(text)![1];
  expect(readFileSync(path, "utf8").length).toBeGreaterThan(900_000);
});

test("在技能的目录里跑，脚本的相对路径对得上；没有这个技能就说没有", async () => {
  const pack = await shell();
  mkdirSync(at("skills/查价/scripts"), { recursive: true });
  writeFileSync(at("skills/查价/scripts/a.sh"), "cat 说明.txt\n"); writeFileSync(at("skills/查价/说明.txt"), "技能里的说明");
  expect((await pack.actions[0].run({ ...look("bash scripts/a.sh"), skill: "查价" }, "")).text).toContain("技能里的说明");
  expect((await pack.actions[0].run({ ...look("ls"), skill: "../bin" }, "")).ok).toBe(false);
});
