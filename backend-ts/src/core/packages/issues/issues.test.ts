import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { fauxBrain } from "../../exam/faux.ts";
import type { Brain } from "../../model.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Who } from "../../inbox.ts";
import type { Package, Worker } from "../../package.ts";
import { buildTools } from "../../tools.ts";
import { Busy, Refused } from "../../turn.ts";
import { viewText } from "../../view.ts";
import { type Board, type Issue, issuesPackage } from "./issues.ts";
import { type Coder, codePackage } from "../code.ts";
import { Projects } from "../projects/book.ts";

/** issue 插件的考题，见 plugins-and-issues.md。派出去的活由考题自己收尾，不花钱。 */
let now: Bench | undefined;
const dirs: string[] = [];
afterEach(() => { now?.dispose(); now = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type Job = Parameters<Worker["start"]>[0];
interface Lab { brain?: () => Brain; dir?: string; /** 开工时报的错。 */ broken?: () => Error | undefined; /** 主人自己正在哪些项目里干活。 */ own?: Record<string, string>; coder?: false | Package; /** 一台电脑上同时最多几个。 */ most?: Record<string, number>; /** 有没有接项目插件。 */ projects?: boolean }
async function open(o: Lab = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "xuanwu-issues-"));
  if (!o.dir) dirs.push(dir);
  const jobs = new Map<string, Job>(), stopped: string[] = [], own = o.own ?? {};
  const code: Package = { id: "code", actions: [], workers: [{
    name: "code", level: "change", levelOf: args => args.then ? "irreversible" : "change", description: "写代码", params: Type.Object({ project: Type.String() }),
    start: job => { const error = o.broken?.(); if (error) throw error; jobs.set(job.id, job); job.progress("开工了"); return { stop: () => { stopped.push(job.id); return Promise.resolve(0); } }; },
    resume: job => { jobs.set(job.id, job); return { stop: () => { stopped.push(job.id); return Promise.resolve(0); } }; },
  }] };
  let book: Projects | undefined;
  const most = o.most ?? {}, plugged = { projects: true };
  const mine = now = await bench(clock => {
    book = o.projects ? new Projects(dir, { now: () => clock.now(), here: "本机", reserved: () => [] }) : undefined;
    return { packages: [...(o.coder === false ? [] : [o.coder ?? code]), issuesPackage({ dir, brain: o.brain, now: () => clock.now(), home: () => "/home/me", projects: () => plugged.projects ? book : undefined, most: machine => most[machine] ?? 2, own: (_machine, project) => own[project] ? { id: own[project], who: "Codex", title: "在改排序" } : undefined })] };
  });
  const seen = (machine: string, ...names: string[]) => book!.report(machine, "/home/me", names.map(name => ({ path: `/home/me/${name}`, remote: `github.com/me/${name}`, usedAt: 1 })), []);
  const pack = () => mine.core.packages.find(one => one.id === "issues")!;
  const outside = async (body: object, from = "linux") => await pack().outside!(body as never, from) as { text: string; issues?: Issue[] };
  const use = async (name: string, args: object) => ((await buildTools(mine.core).find(tool => tool.name === name)!.execute("", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  const board = () => pack().page!.view() as Board;
  const at = (id: number) => board().issues.find(one => one.id === id)?.status;
  const why = (id: number) => board().issues.find(one => one.id === id)?.note ?? "";
  const drag = async (ids: number[], to: string) => { await pack().page!.press({ act: "move", issues: ids, to }); await mine.settle(); };
  /** 外面的 Codex 建几个。 */
  const plan = (...list: Array<Record<string, unknown>>) => outside({ act: "create", by: "Codex", session: "codex-1", issues: list.map((one, i) => ({ key: `k${i + 1}`, project: "/home/me/项目甲", title: `第 ${i + 1} 件`, body: "改对\n## 验收标准\n- 测试过", ...one })) });
  const say = async (from: Who, more: Parameters<Bench["turn"]>[2] = {}) => { await mine.turn(from, "办这件", more); };
  const finish = async (job: string, ok = true, text = "改好了，测试过了") => { jobs.get(job)!.finish(ok, text); await mine.settle(); };
  return { bench: mine, dir, jobs, stopped, own, most, plugged, book: book!, seen, pack, outside, use, board, at, why, drag, plan, say, finish };
}

test("外面的 Codex 只能建和改待定的；开始、取消、改别的状态都没有门", async () => {
  const lab = await open();
  const made = await lab.plan({}, { after: ["k1"] });
  expect(made.issues!.map(one => [one.id, one.status, one.after])).toEqual([[1, "triage", []], [2, "triage", [1]]]);
  expect(lab.board().issues[0]).toMatchObject({ machine: "linux", project: "~/项目甲", by: "Codex" });
  expect(lab.board().issues[1]).toMatchObject({ ref: "Issue #2", after: ["Issue #1"] });
  await lab.outside({ act: "edit", issue: "I1", title: "改个名" });
  for (const issue of ["Issue #1", "issue #1", "#1", "I1", 1]) expect((await lab.outside({ act: "show", issue })).text).toStartWith("Issue #1 改个名");
  await expect(lab.outside({ act: "show", issue: "Issue #1 其他内容" })).rejects.toThrow("编号");
  expect((await lab.outside({ act: "list" })).text).toContain("Issue #2");
  for (const act of ["move", "start", "delete", ""]) await expect(lab.outside({ act, issue: 1, issues: [1], to: "queued" })).rejects.toThrow(Refused);
  await expect(lab.outside({ act: "edit", issue: 1, status: "queued" })).rejects.toThrow(Refused);
  await lab.drag([1], "queued");
  await expect(lab.outside({ act: "edit", issue: 1, title: "偷着改" })).rejects.toThrow("待定");
  expect(lab.jobs.size).toBe(1);
});

test("项目按登记编号筛选，归档先筛项目再翻页，全局数字照旧", async () => {
  const lab = await open({ projects: true });
  lab.seen("linux", "moka", "other");
  const moka = lab.book.find("moka")!.id;
  await lab.plan({ project: "/home/me/moka", title: "最早的归档" },
    { project: "/home/me/moka", title: "在做的任务" }, { project: "/tmp/moka", title: "同名未绑定" },
    ...Array.from({ length: 22 }, (_, i) => ({ project: "/home/me/other", title: `其他归档 ${i}` })));
  await lab.drag([1, ...Array.from({ length: 22 }, (_, i) => i + 4)], "cancelled");
  await lab.drag([2, 3], "queued");
  const load = async (item: string) => await lab.pack().page!.show!(item) as Board;
  const archive = await load(`archive?status=cancelled&project=${moka}`);
  expect(archive.issues.map(one => one.id)).toEqual([1]);
  expect(archive).toMatchObject({ more: false });
  const get = async (query: string) => (await (await import("../../subjectRoutes.ts")).readSubjects(lab.bench.core, "subjects",
    new URL(`http://localhost/api/subjects${query}`), { actor: "fixture", current: () => true })).json();
  const all = await get(""), bound = await get(`?project=${moka}`);
  expect(bound.counts).toEqual(all.counts);
  expect(bound.rows.map((one: { issueId?: number }) => one.issueId)).toContain(2);
  expect(bound.rows.map((one: { issueId?: number }) => one.issueId)).not.toContain(3);
  expect((await get("?project=other")).rows.map((one: { issueId?: number }) => one.issueId)).toContain(3);
});

test("一批要么全建上，要么一个都不建：依赖写错、绕成圈、重名、没写验收，都说清楚哪一个", async () => {
  const lab = await open();
  for (const [bad, word] of [[[{}, { after: ["没有这个"] }], "没有这个"], [[{ after: ["k2"] }, { after: ["k1"] }], "绕成圈"], [[{ title: "一样" }, { title: "一样" }], "一样"], [[{}, { title: "" }], "第 2 个"], [[{ body: "随便写写" }], "验收标准"], [[{ project: "" }], "项目"]] as const) await expect(lab.plan(...bad)).rejects.toThrow(word);
  expect(lab.board().issues).toEqual([]);
  await lab.plan({});
  await expect(lab.plan({})).rejects.toThrow("Issue #1");
});

test("主人拖过去就开始，不出卡；一个项目一次一个，验过了才轮到下一个；有依赖的等前面完成", async () => {
  const lab = await open();
  await lab.plan({ after: ["k2"] }, {}, { project: "/home/me/项目乙" }, { project: "/home/me/项目丙" });
  await lab.drag([1, 2, 3, 4], "queued");
  expect(lab.bench.core.gate.open()).toEqual([]);
  expect([1, 2, 3, 4].map(lab.at)).toEqual(["queued", "doing", "doing", "queued"]);
  expect(lab.why(1)).toContain("Issue #2");
  expect(lab.why(4)).toContain("两个");
  expect(lab.jobs.get("J1")!.task).toContain("Issue #2 第 2 件");
  expect(lab.jobs.get("J1")!.args).toMatchObject({ issueId: 2, project: "~/项目甲", machine: "linux" });
  await lab.finish("J1");
  expect(lab.at(2)).toBe("doing"); // 做完了，等玄武验
  expect(lab.at(4)).toBe("doing"); // 空出来的位子给别的项目
  expect(lab.at(1)).toBe("queued");
  await lab.finish("J2");
  await lab.say("result", { followsUp: true });
  expect(await lab.use("move_issue", { issues: ["I2"], to: "done" })).toContain("怎么验的");
  expect(await lab.use("move_issue", { issues: ["I2"], to: "done", note: "测试 12 个都过，看过改动" })).toContain("Issue #2");
  expect([lab.at(2), lab.at(1)]).toEqual(["done", "doing"]);
});

test("跟玄武说“做 1、2”就排上；别人说的、它自己想到的出卡，主人点了才开始", async () => {
  const lab = await open();
  await lab.plan({}, { project: "/home/me/项目乙" }, { project: "/home/me/项目丙" });
  await lab.say("owner");
  await lab.use("move_issue", { issues: ["1", "#2"], to: "queued" });
  expect([lab.at(1), lab.at(2)]).toEqual(["doing", "doing"]);
  await lab.finish("J1");
  await lab.say("other");
  await lab.use("move_issue", { issues: ["Issue #3", "I3"], to: "queued" });
  expect(lab.at(3)).toBe("triage");
  const [card] = lab.bench.core.gate.open();
  expect(card.state).toBe("card");
  expect(JSON.parse(card.args)).toMatchObject({ issues: [3], seen: "I3@1" });
  for (const part of ["Issue #3", "第 3 件", "项目丙"]) expect(lab.bench.core.gate.preview(card)).toContain(part);
  lab.bench.core.gate.approve(card.id);
  await lab.bench.settle();
  expect(lab.at(3)).toBe("doing");
  // 点过头的，后续算主人交代过的。
  await lab.finish("J3");
  expect(lab.bench.core.store.get("select follows_up from inbox where who='result' order by id desc")!.follows_up).toBe(1);
});

test("卡摆着的时候内容被改了，点了也不算，要重新看", async () => {
  const lab = await open();
  await lab.plan({});
  await lab.say("other");
  await lab.use("move_issue", { issues: ["I1"], to: "queued" });
  await lab.outside({ act: "edit", issue: 1, body: "删库\n## 验收标准\n- 删了" });
  const [card] = lab.bench.core.gate.open();
  lab.bench.core.gate.approve(card.id);
  await lab.bench.settle();
  expect([lab.at(1), lab.jobs.size]).toEqual(["triage", 0]);
});

test("做完要推送、上线的：拖过去先倒数 5 秒，能取消；看得到会推还是会上线", async () => {
  const lab = await open();
  await lab.plan({ then: "push" }, { then: "deploy", project: "/home/me/项目乙" });
  await lab.drag([1], "queued");
  const [row] = lab.bench.core.gate.open();
  expect([row.state, lab.at(1)]).toEqual(["counting", "triage"]);
  expect(lab.bench.core.gate.preview(row)).toContain("推送");
  await lab.bench.pass(6);
  expect(lab.at(1)).toBe("doing");
  expect(lab.jobs.get("J1")!.args).toMatchObject({ then: "push" });
  await lab.drag([2], "queued");
  expect(lab.bench.core.gate.preview(lab.bench.core.gate.open()[0])).toContain("上线");
  lab.bench.core.gate.cancel(lab.bench.core.gate.open()[0].id, "主人点了取消");
  await lab.bench.pass(6);
  expect(lab.at(2)).toBe("triage");
});

test("看板详情列出同一单多轮实际提交，忽略口头汇报和其他单的提交", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-issue-commits-"));
  dirs.push(dir);
  const project = mkdtempSync(join(dir, "项目"));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=测试", "-c", "user.email=test@example.test", ...args], { cwd: project });
    if (run.exitCode) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "开工前");
  const coder: Coder = { id: "codex", name: "Codex", run({ job, step }) {
    git("commit", "--allow-empty", "-qm", `完成 ${job}`);
    step({ said: "提交了：\n  abcdef0 这句不算" });
    return { done: Promise.resolve(), stop: async () => true };
  } };
  const lab = await open({ dir, coder: codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => [coder] }) });
  await lab.plan({ project, machine: "本机" }, { project, machine: "本机" });
  await lab.drag([1], "queued");
  const first = git("rev-parse", "--short", "HEAD");
  await lab.drag([1], "queued");
  const second = git("rev-parse", "--short", "HEAD");
  await lab.drag([1], "done");
  await lab.drag([2], "queued");
  // 单独一页要能直接打开很早以前做完的，所以详情里带着那张卡。
  expect(lab.pack().page!.show!("1")).toMatchObject({ issue: { id: 1, ref: "Issue #1" } });
  expect(lab.pack().page!.show!("1")).toMatchObject({ commits: [
    { hash: first, subject: "完成 J1" }, { hash: second, subject: "完成 J2" },
  ] });
  expect(lab.pack().page!.show!("2")).toMatchObject({ commits: [{ hash: git("rev-parse", "--short", "HEAD"), subject: "完成 J3" }] });
});

test("补漏只给原对话发补充；换 AI、没拿到会话或接不上时，新对话拿到完整交代", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-issue-code-"));
  dirs.push(dir);
  const project = mkdtempSync(join(dir, "项目"));
  const runs: Array<Parameters<Coder["run"]>[0]> = [];
  const coders: Coder[] = ["codex", "claude"].map(id => ({ id, name: id, run(input) {
    runs.push(input);
    input.step({ said: "改好了", thread: id === "codex" ? "对话甲" : undefined });
    return { done: Promise.resolve(), stop: async () => true };
  } }));
  const lab = await open({ dir, coder: codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => coders }) });
  const body = "修复排序\n## 验收标准\n- 日期从新到旧";
  await lab.plan({ project, machine: "本机", agent: "codex", body });
  const queue = async (note: string) => {
    const count = runs.length;
    await lab.pack().page!.press({ act: "move", issues: [1], to: "queued", note });
    await lab.bench.settle();
    expect(runs).toHaveLength(count + 1);
    return runs.at(-1)!;
  };
  expect((await queue("")).prompt).toContain(body);
  const again = await queue("空数组还是报错");
  expect(again.thread).toBe("对话甲");
  expect(again.prompt).toContain("空数组还是报错");
  expect(again.prompt).not.toContain(body);
  expect(again.prompt).not.toContain("第 1 件");
  expect(again.whole.split(body)).toHaveLength(2);
  expect(again.whole).toContain("空数组还是报错");

  await lab.drag([1], "triage");
  await lab.outside({ act: "edit", issue: 1, body: body + "，空日期排最后" });
  expect((await queue("按新要求改")).prompt).toContain("空日期排最后");

  await lab.drag([1], "triage");
  await lab.outside({ act: "edit", issue: 1, agent: "claude" });
  for (const note of ["补一个测试", "再测空日期"]) {
    const fresh = await queue(note);
    expect(fresh.thread).toBeUndefined();
    expect(fresh.prompt.split(body)).toHaveLength(2);
    expect(fresh.prompt).toContain(note);
  }
});

test("漏了的挪回排队，写上要补什么：同一个活接着做，排在最前；推送的不再问，上线的再出一次卡", async () => {
  const lab = await open();
  await lab.plan({ then: "push" }, {}, { then: "deploy", project: "/home/me/项目乙" });
  await lab.drag([1, 2], "queued");
  await lab.bench.pass(6);
  await lab.finish("J1");
  await lab.say("result", { followsUp: true });
  expect(await lab.use("move_issue", { issues: ["I1"], to: "queued" })).toContain("要补什么");
  await lab.use("move_issue", { issues: ["I1"], to: "queued", note: "空数组还是报错" });
  expect([lab.at(1), lab.at(2)]).toEqual(["doing", "queued"]);
  const again = lab.jobs.get("J2")!;
  expect(again.args).toMatchObject({ continue: "J1", then: "push" });
  expect(again.task).toContain("空数组还是报错");
  await lab.drag([3], "queued");
  await lab.bench.pass(6);
  await lab.finish("J3");
  await lab.say("result", { followsUp: true });
  await lab.use("move_issue", { issues: ["I3"], to: "queued", note: "没上成" });
  expect(lab.bench.core.gate.open().at(-1)!.state).toBe("card");
});

test("在做的拖去取消，那个活马上停，下一个接上；活在跑的时候不能直接算完成", async () => {
  const lab = await open();
  await lab.plan({}, {});
  await lab.drag([1, 2], "queued");
  await expect(lab.drag([1], "done")).rejects.toThrow("还在跑");
  await lab.drag([1], "cancelled");
  expect([lab.at(1), lab.at(2), lab.stopped]).toEqual(["cancelled", "doing", ["J1"]]);
});

test("别人一句话动不了排上的和在做的；没开始的，玄武自己能收回", async () => {
  const lab = await open();
  await lab.plan({}, {}, {});
  await lab.drag([1, 2], "queued");
  await lab.say("other");
  await lab.use("move_issue", { issues: ["I1"], to: "cancelled", note: "他说不要了" });
  await lab.use("move_issue", { issues: ["I2"], to: "triage" });
  expect([lab.at(1), lab.at(2)]).toEqual(["doing", "queued"]);
  expect(lab.bench.core.gate.open().map(row => row.state)).toEqual(["card", "card"]);
  await lab.use("move_issue", { issues: ["I3"], to: "cancelled", note: "主人自己已经改了" });
  expect(lab.at(3)).toBe("cancelled");
});

test("全停：在做的停了退回待定，排着的也退回去，不会停一个又开一个；再开始时接着原来的做", async () => {
  const lab = await open();
  await lab.plan({}, {});
  await lab.drag([1, 2], "queued");
  await lab.bench.core.stop(["all"], "主人按了停止");
  await lab.bench.pass(60);
  expect([lab.at(1), lab.at(2), lab.jobs.size]).toEqual(["triage", "triage", 1]);
  await lab.drag([1], "queued");
  expect(lab.jobs.get("J2")!.args).toMatchObject({ continue: "J1" });
});

test("主人自己正在那个项目里干活，就等着，写明在等什么；他停了自动开始", async () => {
  const lab = await open({ own: { "~/项目甲": "s1" } });
  await lab.plan({});
  await lab.drag([1], "queued");
  expect([lab.at(1), lab.why(1).includes("Codex")]).toEqual(["queued", true]);
  delete lab.own["~/项目甲"];
  await lab.bench.pass(20);
  expect(lab.at(1)).toBe("doing");
});

test("玄武自己建的，主人在同一个项目里开工了，写封信让它对一下，一个会话只提一次", async () => {
  const lab = await open();
  await lab.say("other");
  expect(await lab.use("save_issue", { project: "~/项目甲", title: "修排序", body: "改对\n## 验收标准\n- 测试过" })).toContain("Issue #1");
  await lab.bench.pass(20);
  const letters = () => lab.bench.core.store.all("select body from inbox where who='feed'").map(row => row.body);
  expect(letters()).toEqual([]);
  lab.own["~/项目甲"] = "s1";
  await lab.bench.pass(20);
  await lab.bench.pass(20);
  expect(letters().length).toBe(1);
  for (const part of ["Issue #1", "Codex", "在改排序"]) expect(letters()[0]).toContain(part);
});

test("派不出去：只是忙就等着再试；目录没了这种，放到等你，写封信", async () => {
  let error: Error | undefined = new Busy("J9 正在里面改");
  const lab = await open({ broken: () => error });
  await lab.plan({});
  await lab.drag([1], "queued");
  expect([lab.at(1), lab.why(1).includes("J9")]).toEqual(["queued", true]);
  error = new Refused("没有 ~/项目甲 这个目录");
  await lab.bench.pass(20);
  expect([lab.at(1), lab.why(1).includes("没有 ~/项目甲")]).toEqual(["needs_user", true]);
  expect(lab.bench.core.store.get("select body from inbox where who='feed'")!.body).toContain("Issue #1");
  expect(lab.bench.core.store.all("select state from jobs").map(row => row.state)).toEqual(["failed"]);
});

test("没接派活的插件：看板照样记，开始不了，写明为什么", async () => {
  const lab = await open({ coder: false });
  await lab.plan({});
  await lab.drag([1], "queued");
  expect([lab.at(1), lab.why(1).includes("插件")]).toEqual(["queued", true]);
});

test("做完半小时没人验，放到等你，后面的接着排", async () => {
  const lab = await open();
  await lab.plan({}, {});
  await lab.drag([1, 2], "queued");
  await lab.finish("J1", false, "跑了 120 分钟还没完");
  expect(lab.at(1)).toBe("doing");
  await lab.bench.pass(31 * 60);
  expect([lab.at(1), lab.at(2)]).toEqual(["needs_user", "doing"]);
});

test("重启：在做的接着，排着的还在；关机那会儿做完的也对得上", async () => {
  const lab = await open();
  await lab.plan({}, {}, { project: "/home/me/项目乙" });
  await lab.drag([1, 2, 3], "queued");
  await lab.bench.reboot(60);
  expect([1, 2, 3].map(lab.at)).toEqual(["doing", "queued", "doing"]);
  await lab.finish("J1");
  await lab.say("owner");
  await lab.use("move_issue", { issues: ["I1"], to: "done", note: "看过了" });
  expect(lab.at(2)).toBe("doing");
  // 拔掉以后活做完了，再接上要认得。
  const pack = lab.pack();
  lab.bench.core.pull("issues");
  await lab.finish("J2");
  lab.bench.core.plug(pack);
  await lab.bench.pass(1);
  expect(lab.at(3)).toBe("doing");
  await lab.bench.pass(31 * 60);
  expect(lab.at(3)).toBe("needs_user");
});

test("玄武眼前看得到：在做的、等主人的、排着的写清楚，待定的只报数；翻一个能看到全文和来龙去脉", async () => {
  const lab = await open();
  await lab.plan({}, {}, ...Array.from({ length: 12 }, (_, i) => ({ project: "/home/me/项目丁", title: `攒着的 ${i}` })));
  await lab.drag([1, 2], "queued");
  const view = viewText(lab.bench.core, await lab.bench.turn("owner", "进度怎么样"));
  for (const part of ["Issue #1 第 1 件", "Issue #2 第 2 件", "待定 12 个"]) expect(view).toContain(part);
  expect(view).not.toContain("攒着的 11");
  const one = await lab.use("look_issues", { issue: "I1" });
  for (const part of ["验收标准", "J1", "codex-1", "主人"]) expect(one).toContain(part);
  expect(await lab.use("look_issues", { status: "triage", project: "项目丁" })).toContain("攒着的 11");
});

test("改和重名：排上的不能改，要先挪回待定；一样的不重复建；依赖的那个取消了会说出来", async () => {
  const lab = await open();
  await lab.say("owner");
  const one = { project: "~/项目甲", title: "修排序", body: "改对\n## 验收标准\n- 测试过" };
  await lab.use("save_issue", one);
  expect(await lab.use("save_issue", one)).toContain("已经有");
  await lab.use("save_issue", { ...one, title: "补测试", after: ["Issue #1"] });
  expect(await lab.use("save_issue", { id: "I1", after: ["I2"] })).toContain("绕成圈");
  await lab.use("move_issue", { issues: ["I2"], to: "queued" });
  expect(await lab.use("save_issue", { id: "I2", title: "换个名" })).toContain("待定");
  await lab.use("move_issue", { issues: ["I1"], to: "cancelled" });
  await lab.bench.pass(20);
  expect(lab.why(2)).toContain("取消");
});

test("两边讲拆分方法的是同一份文字", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  expect(read("./issue-loop/references/planning.md")).toBe(read("../../../../../skills/xuanwu/references/planning.md"));
});

// —— 绑项目 ——

test("同时做几个，每台电脑各算各的，能改", async () => {
  const lab = await open();
  await lab.plan(...["甲", "乙", "丙"].map(name => ({ project: `/home/me/${name}` })), ...["甲", "乙", "丙"].map(name => ({ project: `/home/me/${name}`, machine: "本机", title: `本机的${name}` })));
  await lab.drag([1, 2, 3, 4, 5, 6], "queued");
  expect([1, 2, 3, 4, 5, 6].map(lab.at)).toEqual(["doing", "doing", "queued", "doing", "doing", "queued"]);
  expect(lab.why(3)).toMatch(/linux.*两个/);
  lab.most.linux = 3;
  await lab.bench.pass(20);
  expect([lab.at(3), lab.at(6)]).toEqual(["doing", "queued"]);
});

test("只写项目名就建得成，开始时才定目录：中间改了默认，按新的去；点名哪台的钉在那台", async () => {
  const lab = await open({ projects: true });
  lab.seen("本机", "moka"); lab.seen("linux", "moka");
  const moka = lab.book.find("moka")!.id;
  await lab.plan({ project: "moka" }, { project: "moka", machine: "本机" });
  expect(lab.board().issues.map(one => one.project)).toEqual(["moka", "moka"]);
  await expect(lab.drag([1], "queued")).rejects.toThrow("还没定");
  expect(lab.at(1)).toBe("triage");
  lab.book.set(moka, { machine: "本机" });
  await lab.drag([2], "queued");
  expect(lab.jobs.get("J1")!.args).toMatchObject({ project: "~/moka" });
  expect(lab.jobs.get("J1")!.args).not.toHaveProperty("machine");
  lab.book.set(moka, { machine: "linux" });
  await lab.drag([1], "queued"); // 不在同一个目录，不用等
  expect(lab.jobs.get("J2")!.args).toMatchObject({ project: "~/moka", machine: "linux" });
  await expect(lab.plan({ project: "没有这个" })).rejects.toThrow("没有叫");
});

test("外面的 Codex 在仓库里提的，认得出是哪个项目，照默认的电脑做；没登记的目录照旧；一样的不重复建", async () => {
  const lab = await open({ projects: true });
  lab.seen("本机", "moka"); lab.seen("linux", "moka");
  lab.book.set(lab.book.find("moka")!.id, { machine: "本机" });
  await lab.plan({ project: "/home/me/moka" }, { project: "/home/me/随手" });
  expect(lab.board().issues.map(one => [one.project, one.machine])).toEqual([["moka", "本机"], ["~/随手", "linux"]]);
  await expect(lab.plan({ project: "moka" })).rejects.toThrow("Issue #1");
  expect((await lab.outside({ act: "list", project: "moka" })).text).not.toContain("随手");
  await lab.drag([1, 2], "queued");
  expect([lab.jobs.get("J1")!.args, lab.jobs.get("J2")!.args]).toMatchObject([{ project: "~/moka" }, { project: "~/随手", machine: "linux" }]);
});

test("以前建的写着目录的，归到那个项目，还在原来的目录做；项目改了名，看板跟着变", async () => {
  const lab = await open({ projects: true });
  await lab.plan({ project: "/home/me/moka" });
  expect(lab.board().issues[0].project).toBe("~/moka");
  lab.seen("本机", "moka"); lab.seen("linux", "moka");
  lab.book.set(lab.book.find("moka")!.id, { machine: "本机", new_name: "记账" });
  expect(lab.board().issues[0]).toMatchObject({ project: "记账", machine: "linux" });
  await lab.drag([1], "queued");
  expect(lab.jobs.get("J1")!.args).toMatchObject({ project: "~/moka", machine: "linux" });
});

test("换了电脑再做，不接着原来那台上的活；拔掉项目插件，绑了项目的按最后知道的目录做", async () => {
  const lab = await open({ projects: true });
  lab.seen("本机", "moka"); lab.seen("linux", "moka");
  const moka = lab.book.find("moka")!.id;
  lab.book.set(moka, { machine: "本机" });
  await lab.plan({ project: "moka" });
  await lab.drag([1], "queued");
  await lab.drag([1], "triage");
  lab.book.set(moka, { machine: "linux" });
  await lab.drag([1], "queued");
  expect(lab.jobs.get("J2")!.args).toMatchObject({ machine: "linux" });
  expect(lab.jobs.get("J2")!.args).not.toHaveProperty("continue");
  await lab.drag([1], "triage");
  lab.plugged.projects = false;
  expect(lab.board().issues[0]).toMatchObject({ project: "~/moka", machine: "linux" });
  await lab.drag([1], "queued");
  expect(lab.jobs.get("J3")!.args).toMatchObject({ project: "~/moka", machine: "linux", continue: "J2" });
});

test("主人自己在另一台的同一个项目里开工了，也提醒对一下；但不在同一个目录，不耽误做", async () => {
  const lab = await open({ projects: true, own: {} });
  lab.seen("本机", "moka");
  lab.book.report("linux", "/home/me", [{ path: "/home/me/work/moka", remote: "github.com/me/moka", usedAt: 1 }], []);
  lab.book.set(lab.book.find("moka")!.id, { machine: "本机" });
  await lab.say("owner");
  await lab.use("save_issue", { project: "moka", title: "修排序", body: "改对\n## 验收标准\n- 测试过" });
  lab.own["~/work/moka"] = "s1";
  await lab.bench.pass(20);
  expect(lab.bench.core.store.all("select body from inbox where who='feed'").length).toBe(1);
  await lab.drag([1], "queued");
  expect(lab.at(1)).toBe("doing");
});

test("只用 Issue 原文起会话名，不带执行提示；模型写错编号就保留默认名", async () => {
  let received = "";
  const faux = await fauxBrain([context => { received = JSON.stringify(context.messages); return say('{"title":"#2｜修复｜消息重复"}'); }, say('{"title":"#99｜修复｜消息重复"}')]);
  const lab = await open({ brain: () => faux.brain });
  faux.brain.onUsage = lab.bench.core.options.brain.onUsage;
  await lab.plan({}, { title: "修复消息重复", body: "收到两次推送。验收标准：只收到一次" });
  await lab.drag([2], "queued");
  expect(faux.left()).toBe(2);
  const title = lab.jobs.get("J1")!.args!.issueTitle as (signal: AbortSignal) => Promise<string | null>;
  expect(await title(new AbortController().signal)).toBe("#2｜修复｜消息重复");
  expect(JSON.parse(lab.bench.core.store.get("select text from journal where kind='usage'")!.text)).toMatchObject({ source: "title", issueId: 2, job: "J1", machine: "本机" });
  for (const part of ["Issue #2", "修复消息重复", "收到两次推送"]) expect(received).toContain(part);
  expect(received).not.toContain("交代单");
  await lab.finish("J1");
  await lab.drag([2], "done");
  await lab.drag([1], "queued");
  const second = lab.jobs.get("J2")!.args!.issueTitle as typeof title;
  expect(await second(new AbortController().signal)).toBeNull();
});

const notices = (lab: Awaited<ReturnType<typeof open>>) => lab.bench.core.store.all("select text from conversation where how='system' and text like '%额度%'");

test("三个排队的只试第一个，限额重启后到点接回原对话，按原顺序做完，只提醒一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-quota-"));
  dirs.push(dir);
  const project = mkdtempSync(join(dir, "项目"));
  const runs: Array<[number | undefined, string | undefined]> = [];
  const coder: Coder = { id: "codex", name: "Codex", run({ issueId, thread, step }) {
    runs.push([issueId, thread]);
    step({ thread: "原对话", said: "看过了" });
    return { done: runs.length === 1 ? Promise.reject(new Error("You’ve hit your usage limit. Try again in ~240 min.")) : Promise.resolve(), stop: async () => true };
  } };
  const lab = await open({ dir, coder: codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => [coder] }) });
  const draft = { machine: "本机", project };
  await lab.plan(draft, { ...draft, agent: "@Codex" }, draft);
  await lab.drag([1, 2, 3], "queued");
  expect([1, 2, 3].map(lab.at)).toEqual(["queued", "queued", "queued"]);
  for (const id of [1, 2, 3]) expect(lab.why(id)).toContain("等 Codex 额度恢复，约 14:00");
  expect(lab.bench.core.jobs.row(1).state).not.toBe("failed");
  expect(lab.bench.core.store.all("select * from inbox where who='result'")).toHaveLength(0);
  expect(notices(lab)).toHaveLength(1);
  const pack = issuesPackage({ dir, now: () => lab.bench.clock.now(), home: () => dir, own: () => undefined });
  lab.bench.swap({ packages: [lab.bench.core.packages.find(p => p.id === "code")!, pack] });
  await lab.bench.reboot(239 * 60);
  expect(runs).toEqual([[1, undefined]]);
  await lab.bench.pass(60);
  for (const id of [1, 2, 3]) {
    expect(lab.why(id)).toBe("做完了，等玄武验");
    await lab.drag([id], "done");
  }
  expect(runs).toEqual([[1, undefined], [1, "原对话"], [2, undefined], [3, undefined]]);
  expect(notices(lab)).toHaveLength(1);
});

test("没说恢复时间每半小时只派一个，别家照常做，看板可提前试，没恢复也不重复提醒", async () => {
  const lab = await open({ most: { linux: 1 } });
  await lab.plan({ agent: "codex" }, { project: "~/乙", agent: "codex" }, { project: "~/丙", agent: "claude" });
  await lab.drag([1, 2, 3], "queued");
  await lab.finish("J1", false, "usage_limit_reached");
  expect([1, 2, 3].map(lab.at)).toEqual(["queued", "queued", "doing"]);
  expect(lab.why(2)).toContain("30 分钟");
  await lab.finish("J2");
  lab.most.linux = 3;
  await lab.bench.pass(30 * 60 - 1);
  expect(lab.jobs.size).toBe(2);
  await lab.bench.pass(1);
  expect(lab.jobs.size).toBe(3);
  expect(lab.jobs.get("J3")!.args).toMatchObject({ issueId: 1, continue: "J1" });
  await lab.bench.pass(20);
  expect(lab.jobs.size).toBe(3);
  await lab.finish("J3", false, "insufficient_quota");
  await lab.pack().page!.press({ act: "retry", agent: "codex" });
  expect(lab.jobs.size).toBe(4);
  await lab.finish("J4");
  expect(lab.jobs.get("J5")!.args).toMatchObject({ issueId: 2, agent: "codex" });
  expect(notices(lab)).toHaveLength(1);
});

test("网络错误、短时限流、普通失败仍交给玄武，成功汇报里的额度提示不算报错", async () => {
  for (const [ok, text] of [[false, "fetch failed"], [false, "HTTP 429 Too Many Requests"], [false, "测试失败"], [true, "测试了 usage_limit_reached"]] as const) {
    const lab = await open();
    await lab.plan({ agent: "codex" });
    await lab.drag([1], "queued");
    await lab.finish("J1", ok, text);
    expect(lab.why(1)).toBe(ok ? "做完了，等玄武验" : "没做成，等玄武定");
    expect(lab.bench.core.store.all("select * from inbox where who='result'")).toHaveLength(1);
    expect(notices(lab)).toHaveLength(0);
    lab.bench.dispose();
    now = undefined;
  }
});

test("主脑没有额度时保留验收信，恢复那一刻不能先判超时", async () => {
  let paused = true;
  const { brain } = await fauxBrain();
  brain.quotaPaused = () => paused;
  const lab = await open({ brain: () => brain });
  await lab.plan({});
  await lab.drag([1], "queued");
  await lab.finish("J1");
  await lab.bench.pass(3600);
  expect(lab.why(1)).toBe("做完了，等玄武验");
  paused = false;
  await lab.bench.pass(30);
  expect(lab.at(1)).toBe("doing");
  await lab.bench.pass(31 * 60);
  expect(lab.at(1)).toBe("needs_user");
});

test("同一刻排的也能挪到前后，派活照新顺序，排第一的仍要等依赖", async () => {
  const lab = await open({ own: { "~/项目甲": "忙着" } });
  await lab.plan({}, {}, { after: ["k2"] }, {});
  await lab.drag([1, 2, 3, 4], "queued");
  const reorder = (issue: number, target: number, side: string) => lab.pack().page!.press({ act: "reorder", issue, target, side });
  await reorder(3, 1, "before");
  await reorder(1, 4, "after");
  expect(lab.board().issues.map(one => one.id)).toEqual([3, 2, 4, 1]);
  expect(lab.why(3)).toContain("Issue #2");
  delete lab.own["~/项目甲"];
  await lab.bench.pass(16);
  expect(lab.jobs.get("J1")!.args!.issueId).toBe(2);
  await expect(reorder(4, 2, "before")).rejects.toThrow("排队");
  await lab.finish("J1");
  await lab.drag([2], "done");
  expect(lab.jobs.get("J2")!.args!.issueId).toBe(3);
});
