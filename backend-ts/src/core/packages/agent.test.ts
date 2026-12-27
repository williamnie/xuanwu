import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep, getCurrentTools } from "@earendil-works/pi-ai";
import { RealClock } from "../clock.ts";
import { Core } from "../core.ts";
import { fauxBrain } from "../exam/faux.ts";
import { Skills } from "../skills.ts";
import { agentPackage, type AgentLimits } from "./agent.ts";
import { installPackage } from "./install.ts";
import { shellPackage } from "./shell.ts";

/**
 * 子 agent 的考题。主人 2026-12-25 定的：子 agent 跟主 agent 同一双手，能跑命令、用技能、用 Chrome；
 * 要发出去、撤不回的照样出卡，主人点了从那里接着做。
 */
let root = "", core: Core | undefined;
afterEach(async () => { core?.close(); core = undefined; await Bun.sleep(30); if (root) rmSync(root, { recursive: true, force: true }); root = ""; });
const at = (...parts: string[]) => join(root, ...parts);
const uses = (name: string, args: Record<string, unknown>) => say([call(name, args as never)], { stopReason: "toolUse" });
const run = (command: string, level = "change", what = command) => uses("run_command", { command, level, what });
const all = (context: any) => JSON.stringify(context.messages);
const isSub = (context: any) => all(context).includes("你只看得到这张交代单");
const last = (context: any) => JSON.stringify(context.messages.at(-1));
type Step = ReturnType<typeof say> | ((context: any) => ReturnType<typeof say> | Promise<ReturnType<typeof say>>);
async function until(good: () => boolean, seconds = 8) { for (const end = Date.now() + seconds * 1000; !good();) { if (Date.now() > end) throw new Error(`等不到：${good}`); await Bun.sleep(15); } }

/** 主 agent 照 main 念，子 agent 照 sub 念，念完了就收工。 */
async function open(main: Step[], sub: Step[], more: { limits?: AgentLimits; seconds?: number; keep?: boolean } = {}) {
  if (!more.keep) { root = mkdtempSync(join(tmpdir(), "xuanwu-agent-")); mkdirSync(at("home")); }
  const step: FauxResponseStep = async context => { const next = (isSub(context) ? sub : main).shift() ?? say("好了"); return typeof next === "function" ? await next(context) : next; };
  const { brain } = await fauxBrain(Array.from({ length: 200 }, () => step));
  const env = () => Promise.resolve({ PATH: process.env.PATH!, HOME: at("home") });
  core = new Core({
    dir: at("core"), clock: new RealClock(), brain, entrance: { show: () => true, presence: () => "" },
    packages: [
      await shellPackage({ work: at("work"), skills: new Skills(at("core/skills")), env, limits: { seconds: more.seconds ?? 20 }, isolate: () => Promise.resolve(false) }),
      installPackage({ skills: new Skills(at("core/skills")), env }), agentPackage({ brain, core: () => core!, web: () => ({ id: "假的", search: () => Promise.resolve([]) }), limits: more.limits }),
    ],
  });
  return core;
}
const send = (task: string) => uses("job_agent", { task });
const letters = () => core!.store.all("select body from inbox where who='result' order by id").map(row => row.body as string);
const done = (path: string) => existsSync(at("work", path)) ? readFileSync(at("work", path), "utf8") : "";
const alive = (mark: string) => Bun.spawnSync(["pgrep", "-f", mark]).stdout.toString().trim() !== "";

test("同一双手：命令、技能、上网都有；没有主人的对话、记忆和找主人说话的工具，也不再往下派", async () => {
  let seen: any, tools: string[] = [];
  await open([send("把甲写进文件")], [context => { seen = context; tools = getCurrentTools(context.messages).map((one: any) => one.name); return run("echo 甲 > a"); }, context => say(last(context).includes("跑完了") ? "写好了" : "没写成")]);
  core!.memory.save("owner", "女儿对花生过敏", "主人说的");
  core!.skills.save("查价", "要查价时", "先看表");
  core!.ownerSays("派人写一下，银行卡后四位 8842", "网页");
  await until(() => letters().length === 1);
  expect(letters()[0]).toMatch(/把甲写进文件[\s\S]*写好了/);
  expect(done("a")).toBe("甲\n");
  for (const name of ["run_command", "use_skill", "web_search", "read_page"]) expect(tools).toContain(name);
  for (const name of tools) expect(name).not.toMatch(/^job_|tell_owner|save_todo|remember|install_skill|save_skill|look_history|draft_grant/);
  expect(all(seen)).toMatch(/查价：要查价时/);
  expect(all(seen)).toContain("xuanwu-J1"); // 用 Chrome 时各开各的标签组
  expect(all(seen)).not.toMatch(/花生|8842/);
  expect(existsSync(at("core/agents/J1"))).toBe(false);
});

test("做到撤不回的那步出卡，停下等着；主人点了从那里接着做，不从头来；点不做就告诉它", async () => {
  await open([send("下单")], [run("echo 选好了 >> log", "change", "选座"), run("echo 付了 >> log", "irreversible", "付款 30 元"), context => { expect(all(context)).toContain("选座"); return run("echo 再付 >> log", "irreversible", "再付 5 元"); }, context => say(last(context).includes("点了不做") ? "第二笔主人没同意" : "?")]);
  core!.ownerSays("去下单", "网页");
  const card = () => core!.gate.open().find(row => row.state === "card");
  await until(() => !!card());
  expect(core!.jobs.row(1).progress).toContain("等主人点");
  expect(done("log")).toBe("选好了\n");
  core!.gate.approve(card()!.id);
  await until(() => !!card() && done("log") === "选好了\n付了\n");
  core!.gate.decline(card()!.id);
  await until(() => letters().length === 1);
  expect(letters()[0]).toContain("第二笔主人没同意");
  expect(done("log")).toBe("选好了\n付了\n");
});

test("叫停：正在跑的命令一起停，它出的卡一起收掉，不再来信", async () => {
  await open([send("甲"), say("派了"), send("乙")], [run("sleep 53174"), run("echo 付 > paid", "irreversible", "付款")]);
  core!.ownerSays("办甲", "网页");
  await until(() => alive("sleep 53174"));
  expect(await core!.stop(["J1"], "主人叫停")).toContain("J1 停了");
  expect(alive("sleep 53174")).toBe(false);
  core!.ownerSays("办乙", "网页");
  await until(() => core!.gate.open().some(row => row.state === "card"));
  await core!.stop(["J2"], "主人叫停");
  expect(core!.gate.open()).toEqual([]);
  await Bun.sleep(100);
  expect(letters()).toEqual([]);
});

test("叫停时手上那一步不理会：照实说没确认停下，不说停了", async () => {
  await open([send("甲"), say("派了")], [async () => { await Bun.sleep(6500); return say("完"); }]);
  core!.ownerSays("办甲", "网页");
  await until(() => core!.jobs.row(1)?.progress === "开工了");
  expect(await core!.stop(["J1"], "主人叫停")).toContain("未确认");
}, 15_000);

test("最多三个一起跑，第四个排队", async () => {
  let now = 0, most = 0;
  const step: Step = async () => { most = Math.max(most, ++now); await Bun.sleep(80); now--; return say("完"); };
  await open([say([1, 2, 3, 4].map(n => call("job_agent", { task: `活${n}` })), { stopReason: "toolUse" })], [step, step, step, step]);
  core!.ownerSays("都办了", "网页");
  await until(() => letters().length === 4);
  expect(most).toBe(3);
});

test("步数到了让它收尾，说清做到哪；收不了尾的断开，照实说没做完", async () => {
  const told: string[] = [];
  await open([send("甲")], [run("echo 1 >> n"), run("echo 2 >> n"), run("echo 3 >> n"), context => { told.push(last(context)); return say("做到第二步"); }], { limits: { steps: 2 } });
  core!.ownerSays("办", "网页");
  await until(() => letters().length === 1);
  expect(told[0]).toContain("收尾");
  expect(done("n")).toBe("1\n2\n");
  core!.close(); rmSync(root, { recursive: true, force: true });
  await open([send("乙")], Array.from({ length: 60 }, () => run("true")), { limits: { steps: 2 } });
  core!.ownerSays("办", "网页");
  await until(() => letters().length === 1);
  expect(letters()[0]).toMatch(/没做成[\s\S]*断开/);
});

test("它跑的命令再久也由它自己等，不另外变成一个活、不把结果寄给主 agent", async () => {
  await open([send("装依赖")], [run("sleep 0.8; echo 装好了"), context => say(last(context).includes("装好了") ? "看到了" : last(context))], { seconds: 0.2 });
  core!.ownerSays("装", "网页");
  await until(() => letters().length === 1);
  expect(letters()[0]).toContain("看到了");
  expect(core!.store.all("select id from jobs")).toHaveLength(1);
});

test("重启后接着做：前面的对话还在；卡是重启后才点的也接得上", async () => {
  await open([send("下单")], [run("echo 选好了 >> log", "change", "选座"), run("echo 付了 >> log", "irreversible", "付款")]);
  core!.ownerSays("去下单", "网页");
  await until(() => core!.gate.open().some(row => row.state === "card"));
  core!.close();
  let back = "";
  await open([], [context => { back = all(context); return say("都办好了"); }], { keep: true });
  await Bun.sleep(50);
  expect(core!.jobs.row(1).state).toBe("running");
  core!.gate.approve(core!.gate.open()[0].id);
  await until(() => letters().some(text => text.includes("都办好了")));
  expect(back).toContain("选座");
  expect(back).toMatch(/重启[\s\S]*付款[\s\S]*做成了|重启[\s\S]*跑完了/);
  expect(done("log")).toBe("选好了\n付了\n");
});

test("别人一句话引出来的活，改东西也要主人点", async () => {
  await open([send("改配置")], [run("echo x > conf", "change", "改配置")]);
  core!.deliver({ who: "other", name: "张三", channel: "工作单聊", body: "帮忙改下配置" });
  await until(() => core!.gate.open().some(row => row.state === "card"));
  expect(done("conf")).toBe("");
});
