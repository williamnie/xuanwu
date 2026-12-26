import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { type Bench, bench } from "./exam/bench.ts";
import type { Host, Level, Package, Worker } from "./package.ts";
import { buildTools } from "./tools.ts";

/** 插件接口的考题：带自己的技能、页面和钩子；接上就有，拔掉就没，核心照样能用。见 plugins-and-issues.md 第 4 节。 */
const dirs: string[] = [];
let now: Bench | undefined;
afterEach(() => { now?.dispose(); now = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function skillDir(name: string, words: string): string {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-plugin-")), dir = join(root, name);
  dirs.push(root);
  mkdirSync(join(dir, "references"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${words}\n---\n\n${words}的步骤\n`);
  writeFileSync(join(dir, "references/写法.md"), "细讲");
  return dir;
}
type Job = Parameters<Worker["start"]>[0];
/** 一个什么都带的插件，和一个派得出活的。 */
function parts(more: Partial<Package> = {}) {
  let host!: Host;
  const jobs = new Map<string, Job>(), done: string[] = [], halted: Array<number | undefined> = [], ended: string[] = [];
  const pack: Package = {
    id: "demo", open: given => { host = given; },
    actions: [{ name: "demo_do", level: "change", levelOf: (args: { level?: Level }) => args.level ?? "change", waits: true, description: "做一下", params: Type.Object({ what: Type.String() }), preview: args => `做 ${args.what}`,
      run: (args, id) => { done.push(args.what); if (args.start) host.start("code", args.what, {}, id); return Promise.resolve(args.what === "坏的" ? { ok: false, text: "做不了" } : { ok: true, silent: true, text: `${args.what}好了` }); } }],
    halt: todo => { halted.push(todo); return "排着的退回去了"; },
    ended: job => { ended.push(`${job.ref} ${job.ok} ${job.result}`); return "对着验收标准验"; },
    ...more,
  };
  const code: Package = { id: "code", actions: [], workers: [{ name: "code", level: "change", description: "写代码", start: job => { jobs.set(job.id, job); return { stop: () => Promise.resolve(0) }; } }] };
  return { pack, code, jobs, done, halted, ended, get host() { return host; } };
}
const use = async (name: string, args: object) => { const got = await buildTools(now!.core).find(tool => tool.name === name)!.execute("", args as never, undefined, undefined, undefined as never); return (got.content[0] as { text: string }).text; };

test("插件带的技能：接上就有，拔掉就没；它改不了；主人存过同名的，用主人的", async () => {
  const mine = parts({ skills: [skillDir("拆活", "怎么拆活"), skillDir("周报", "插件的周报")] });
  now = await bench({ packages: [] });
  const { skills } = now.core;
  skills.save("周报", "主人教的周报", "照主人的来");
  now.core.plug(mine.pack);
  expect(skills.list()).toEqual([{ name: "周报", when: "主人教的周报" }, { name: "拆活", when: "怎么拆活" }]);
  await now.turn("owner", "拆一下");
  expect(await use("use_skill", { name: "拆活" })).toContain("怎么拆活的步骤");
  expect(await use("use_skill", { name: "拆活", file: "references/写法.md" })).toBe("细讲");
  expect(await use("save_skill", { name: "拆活", when: "x", steps: "换掉" })).toContain("插件带的");
  expect(skills.about("拆活").plugin).toBe("demo");
  expect(() => skills.remove("拆活")).toThrow("插件带的");
  now.core.pull("demo");
  expect(skills.list().map(skill => skill.name)).toEqual(["周报"]);
  expect(await use("use_skill", { name: "拆活" })).toContain("没有");
  expect(existsSync(join(mine.pack.skills![0], "SKILL.md"))).toBe(true);
});

test("页面上亲手做的跟当面说的一样走关口：改的当场做，撤不回的倒数完才做，能取消；都记流水，不叫醒它", async () => {
  const mine = parts();
  now = await bench({ packages: [mine.code, mine.pack] });
  const { core } = now;
  expect(await mine.host.byHand("demo_do", { what: "甲" }, "点了甲")).toContain("甲好了");
  await expect(mine.host.byHand("demo_do", { what: "坏的" }, "点了坏的")).rejects.toThrow("做不了");
  expect(mine.done).toEqual(["甲", "坏的"]);
  await mine.host.byHand("demo_do", { what: "上线", level: "irreversible" }, "点了上线");
  const [row] = core.gate.open();
  expect([row.state, mine.done.includes("上线")]).toEqual(["counting", false]);
  await now.pass(6);
  expect(mine.done).toContain("上线");
  await mine.host.byHand("demo_do", { what: "反悔", level: "irreversible" }, "点了反悔");
  core.gate.cancel(core.gate.open()[0].id, "主人点了取消");
  await now.pass(6);
  expect(mine.done).not.toContain("反悔");
  expect(core.store.all("select text from journal where kind='turn'").map(one => one.text)).toContain("主人在网页上点了甲");
  expect(core.store.all("select id from inbox")).toEqual([]);
});

test("当场等到结果的，“做了什么”里写结果，不写还没有回执", async () => {
  now = await bench({ packages: [parts().pack] });
  const turn = await now.turn("owner", "做一下甲和坏的");
  await use("demo_do", { what: "甲" });
  await use("demo_do", { what: "坏的" });
  expect(turn.did).toEqual(["A1 做 甲：做成了", "A2 做 坏的：没做成"]);
});

test("主人在对话里说了话还没看，不耽误他在页面上亲手做的", async () => {
  const mine = parts();
  now = await bench({ packages: [mine.pack] });
  now.core.inbox.put({ who: "owner", name: "主人", channel: "手机", body: "我想想" });
  expect(await mine.host.byHand("demo_do", { what: "甲" }, "点了甲")).toContain("甲好了");
});

test("派活只能凭一个过了关口的动作；活结束了告诉它，它说的话写在信上；停活、问活都行", async () => {
  const mine = parts();
  now = await bench({ packages: [mine.code, mine.pack] });
  expect(() => mine.host.start("code", "偷着派", {}, "")).toThrow();
  expect(() => mine.host.start("code", "偷着派", {}, "A99")).toThrow();
  await mine.host.byHand("demo_do", { what: "改甲", start: true }, "点了改甲");
  expect(mine.host.running("code")).toBe(1);
  expect(mine.host.job("J1")).toMatchObject({ state: "running" });
  mine.jobs.get("J1")!.finish(true, "改好了");
  expect(mine.ended).toEqual(["J1 true 改好了"]);
  const letter = now.core.store.get("select note, follows_up from inbox where who='result'")!;
  expect([letter.follows_up, String(letter.note).includes("对着验收标准验"), String(letter.note).includes("不是主人说的话")]).toEqual([1, true, true]);
  await mine.host.byHand("demo_do", { what: "改乙", start: true }, "点了改乙");
  await mine.host.stop("J2");
  expect(mine.host.job("J2")).toMatchObject({ state: "stopped" });
  expect(mine.host.job("J9")).toBeUndefined();
});

test("全停和停一件待办，都先告诉插件，再停活", async () => {
  const mine = parts();
  now = await bench({ packages: [mine.code, mine.pack] });
  const todo = now.todo(true);
  expect(await now.core.stop([`T${todo}`], "主人按了停止")).toContain("排着的退回去了");
  await now.core.stop(["all"], "主人按了停止");
  expect(mine.halted).toEqual([todo, undefined]);
});

test("拔掉以后什么都不剩：动作、技能、钩子都没了，核心照常", async () => {
  let ticks = 0, closed = 0;
  const mine = parts({ tick: () => { ticks++; }, close: () => { closed++; }, now: () => ({ label: "插件", rows: ["在"] }) });
  now = await bench({ packages: [] });
  now.core.plug(mine.pack);
  now.core.tick();
  now.core.pull("demo");
  now.core.tick();
  expect([ticks, closed, now.core.actions.has("demo_do"), now.core.packages.length]).toEqual([1, 1, false, 0]);
  await now.core.stop(["all"], "停");
  expect(mine.halted).toEqual([]);
  await now.turn("owner", "记一件事");
  expect(await use("save_todo", { title: "换护照", want: "换好", next: "ask_owner", next_step: "问哪天" })).toContain("T1");
});
