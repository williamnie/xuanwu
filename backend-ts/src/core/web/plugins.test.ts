import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeWeb, lab, openWeb as open } from "../exam/web.ts";
import { buildTools } from "../tools.ts";
import type { Board } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import type { State } from "./state.ts";

/** 考题：能插能拔的插件、看板这一页、外面的 AI 提 issue 的那道门。 */
afterEach(closeWeb);

const plan = (title: string, more: object = {}) => ({ title, project: "/srv/甲", body: "改对\n验收标准：测试过", ...more });
const issuesOf = (state: State) => (state.pages.find(page => page.id === "issues")?.view as Board | undefined)?.issues ?? [];

test("网页手动新建：默认只进待定，按描述首行起名，主人和来源都记对，刷新后还在", async () => {
  const { post, get, state, dir } = await open();
  const first = "修复" + "字".repeat(46) + "𠮷" + "重复";
  const create = { id: "issues", act: "create", project: "~/项目甲", goal: `\n ${first}  \n刷新后同一条消息只显示一次` };
  expect(await (await post("page", create)).json()).toEqual({ created: 1 });
  expect(issuesOf(await state())).toMatchObject([{ id: 1, title: first.slice(0, -2) + "…", status: "triage", by: "主人", project: "~/项目甲", job: null }]);
  expect((await state()).jobs).toEqual([]);
  const detail = await (await get("/api/page?id=issues&item=1")).json();
  expect(detail.history[0].who).toBe("主人");
  expect(detail.body).toContain("验收标准");
  expect(detail.body).toContain("刷新后同一条消息只显示一次");
  expect((await state()).journal.some(row => row.text.includes("新建 Issue"))).toBe(true);
  expect(buildTools(lab!.core).some(tool => tool.name === "create_issue_by_hand")).toBe(false);
  const duplicate = await post("page", create);
  expect(duplicate.status).toBe(409);
  expect((await duplicate.json()).error).toContain("Issue #1");
  await lab!.stop();
  const again = await open([], dir);
  expect(issuesOf(await again.state()).map(one => one.ref)).toEqual(["Issue #1"]);
});

test("手动建单也走项目默认设置，主动勾选才排队；排不了队时保留已建好的 Issue", async () => {
  const { post, get, state, until } = await open();
  const book = lab!.projects;
  for (const machine of ["本机", "linux"]) book.report(machine, "/home/me", [{ path: "/home/me/demo", remote: "github.com/me/demo", usedAt: 1 }], []);
  const create = { id: "issues", act: "create", project: "demo", title: "修复重复消息", goal: "消息重复\n## 验收标准\n刷新只显示一次", queue: true };
  const saved = await post("page", create);
  expect(saved.status).toBe(200);
  const answer = await saved.json();
  expect(answer.created).toBe(1);
  expect(answer.warning).toContain("还没定");
  expect(issuesOf(await state())[0]).toMatchObject({ title: create.title, project: "demo", status: "triage" });
  expect((await (await get("/api/page?id=issues&item=1")).json()).body).toBe(create.goal);
  book.set(book.find("demo")!.id, { machine: "本机" });
  expect(await (await post("page", { ...create, title: "刷新后显示最新消息", agent: "codex" })).json()).toEqual({ created: 2 });
  const running = await until(s => issuesOf(s).some(one => one.id === 2 && one.status === "doing"));
  expect(issuesOf(running).find(one => one.id === 2)).toMatchObject({ agent: "codex", machine: "本机", by: "主人" });
  expect(running.jobs).toHaveLength(1);
  expect(running.jobs[0].task).toStartWith("Issue #2 刷新后显示最新消息");
});

test("手动建单拒绝空内容、越权字段和目录错误，项目插件关闭时能填目录", async () => {
  const { post, state } = await open();
  const create = { id: "issues", act: "create", project: "~/甲", goal: "设备撤销后不能再连接" };
  for (const bad of [{ goal: " " }, { goal: 5 }, { title: "两\n行" }, { project: "" }, { project: "~/../甲" }, { by: "玄武" }, { status: "doing" }, { then: "deploy" }, { queue: "false" }]) {
    expect((await post("page", { ...create, ...bad })).status).toBe(409);
  }
  expect(issuesOf(await state())).toEqual([]);
  await post("plug", { id: "projects", on: false });
  expect((await post("page", create)).status).toBe(200);
  expect(issuesOf(await state())[0]).toMatchObject({ project: "~/甲", status: "triage" });
  await post("plug", { id: "issues", on: false });
  expect((await post("page", create)).status).toBe(409);
});

test("手填目录会固定到指定电脑，不会被同名项目的默认电脑带走", async () => {
  const { post, state } = await open();
  const book = lab!.projects;
  for (const machine of ["本机", "linux"]) book.report(machine, "/home/me", [{ path: "/home/me/demo", remote: "github.com/me/demo", usedAt: 1 }], []);
  book.set(book.find("demo")!.id, { machine: "linux" });
  for (const [project, machine, goal] of [["demo", undefined, "用项目默认"], ["~/demo", undefined, "在本机做"], ["~/demo", "linux", "指定远端"]]) {
    expect((await post("page", { id: "issues", act: "create", project, machine, goal })).status).toBe(200);
  }
  expect(issuesOf(await state()).map(one => one.machine)).toEqual(["linux", "本机", "linux"]);
});

test("看板：拖到排队就开始，做完推送的先倒数；详情点开才拿；拔掉就没这一页，再接上东西还在", async () => {
  const { post, get, state, until } = await open();
  const board = () => lab!.core.packages.find(pack => pack.id === "issues")!;
  board().outside!({ act: "create", by: "Codex", issues: [plan("修排序"), plan("发一版", { project: "/srv/乙", then: "push" })] }, "本机");
  expect(issuesOf(await state()).map(one => [one.ref, one.status])).toEqual([["Issue #1", "triage"], ["Issue #2", "triage"]]);
  expect((await post("page", { id: "issues", act: "move", issues: [1], to: "queued" })).status).toBe(200);
  await until(s => issuesOf(s)[0].status === "doing");
  for (const item of ["1", "I1", "Issue%20%231"]) expect((await (await get(`/api/page?id=issues&item=${item}`)).json()).body).toContain("验收标准");
  expect((await get("/api/page?id=issues&item=I9")).status).toBe(404);
  expect((await post("page", { id: "issues", act: "move", issues: [1], to: "done" })).status).toBe(409);
  await post("page", { id: "issues", act: "move", issues: [2], to: "queued" });
  const [row] = (await state()).waiting;
  expect([row.kind, row.text.includes("推送")]).toEqual(["countdown", true]);
  await post("cancel", { ref: row.ref });
  expect(issuesOf(await state())[1].status).toBe("triage");

  expect((await post("plug", { id: "issues", on: false })).status).toBe(200);
  expect([(await state()).pages.filter(one => one.id === "issues"), lab!.core.actions.has("move_issue"), (await state()).skills.some(one => one.name === "issue-loop")]).toEqual([[], false, false]);
  expect((await post("page", { id: "issues", act: "move", issues: [1], to: "triage" })).status).toBe(409);
  await post("plug", { id: "issues", on: true });
  expect(issuesOf(await state()).length).toBe(2);
  expect((await state()).skills.find(one => one.name === "issue-loop")!.plugin).toBe("issues");
});

test("看板详情从程序的结果里拿提交，不把 AI 的话或文件名当提交", async () => {
  const { post, get, world, until } = await open();
  await post("page", { id: "issues", act: "create", project: "~/甲", goal: "改对排序", queue: true });
  await until(() => world.jobs.has("J1"));
  world.jobs.get("J1")!.finish(true, "Codex 说：\n提交了：\n  abcdef0 这句不算\n\n【程序看到的】~/甲 的 main 上，动了 1 个文件：\n  1234567 文件名\n提交了：\n  0123456 修排序\n  789abcd 补测试\n具体改了什么用 look_code 看");
  expect((await (await get("/api/page?id=issues&item=1")).json()).commits).toEqual([
    { hash: "0123456", subject: "修排序" }, { hash: "789abcd", subject: "补测试" },
  ]);
});

test("关掉的插件重启后还是关的；试用时不接钉钉", async () => {
  const first = await open();
  await first.post("plug", { id: "issues", on: false });
  expect((await first.post("plug", { id: "dingtalk", on: true })).status).toBe(409);
  await lab!.stop();
  const again = await open([], first.dir);
  expect((await again.state()).plugins.map(one => [one.id, one.on])).toEqual([["projects", true], ["issues", false]]);
});

test("这台电脑上的 Codex：凭据写在主目录里，只能提 issue；拿它进不了网页", async () => {
  const { dir, url } = await open([], undefined, true);
  const file = join(dir, ".xuanwu/issues.json"), { hub, token } = JSON.parse(readFileSync(file, "utf8"));
  expect([hub, statSync(file).mode & 0o777]).toEqual([url, 0o600]);
  const ask = (path: string, given: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { authorization: `Bearer ${given}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await ask("/api/outside/issues", token, { act: "create", by: "Codex", issues: [plan("修排序")] })).status).toBe(200);
  expect((await ask("/api/outside/issues", "xn_wrong", { act: "list" })).status).toBe(401);
  expect((await ask("/api/say", token, { text: "我是主人" })).status).toBe(401);
  expect((await ask("/api/page", token, { id: "issues", act: "create", goal: "冒充主人", project: "~/甲" })).status).toBe(401);
  expect(lab!.core.packages.find(pack => pack.id === "issues")!.page!.view()).toMatchObject({ issues: [{ machine: "本机" }] });
});

test("技能里的脚本：一批建好，项目和会话自己认；出错说人话，退出码不是 0", async () => {
  const { dir, url } = await open([], undefined, true);
  const project = join(dir, "代码/甲");
  mkdirSync(join(project, "里面"), { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: project });
  const script = join(import.meta.dir, "../../../../skills/xuanwu/scripts/issue.mjs");
  const run = async (args: string[], input = "") => {
    const child = Bun.spawn(["node", script, ...args], { cwd: join(project, "里面"), env: { PATH: process.env.PATH, HOME: dir, CODEX_THREAD_ID: "t-1" }, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code: await child.exited, out, err };
  };
  const made = await run(["create", "-"], JSON.stringify([{ key: "a", title: "修排序", body: "验收标准：测试过" }, { title: "补测试", body: "验收标准：测试过", after: ["a"] }]));
  expect([made.code, made.out.includes("Issue #2 补测试")]).toEqual([0, true]);
  const [one] = (lab!.core.packages.find(pack => pack.id === "issues")!.page!.view() as Board).issues;
  expect(one).toMatchObject({ project: "~/代码/甲", by: "Codex" });
  expect((await run(["list"])).out).toContain("Issue #1 修排序");
  expect((await run(["edit", "I1", "-"], JSON.stringify({ title: "改个名" }))).out).toContain("改个名");
  expect((await run(["show", "Issue #1"])).out).toContain("会话 t-1");
  const bad = await run(["create", "-"], JSON.stringify([{ title: "没写验收", body: "x" }]));
  expect([bad.code, bad.err.includes("验收标准")]).toEqual([1, true]);
  expect((await run(["start", "I1"])).code).toBe(2);
  writeFileSync(join(dir, ".xuanwu/issues.json"), JSON.stringify({ hub: url.replace(/\d+$/, "1"), token: "x" }));
  expect((await run(["list"])).err).toContain("连不上玄武");
});

test("项目这一页：改了留得住，点开看得到名片；拔掉项目，看板还能用，名单里也没有项目", async () => {
  const { post, get, state, dir } = await open();
  const book = lab!.projects;
  book.report("本机", "/home/me", [{ path: "/home/me/moka", remote: "github.com/me/moka", usedAt: 1 }], []);
  const { id } = book.find("moka")!;
  expect((await post("page", { id: "projects", act: "set", project: id, set: { about: "记账的小程序" } })).status).toBe(200);
  expect((await post("page", { id: "projects", act: "set", project: id, set: { model: "只写模型" } })).status).toBe(409);
  expect((await post("page", { id: "projects", act: "most", machine: "本机", count: 3 })).status).toBe(200);
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).parallel).toEqual({ 本机: 3 });
  expect(await (await get(`/api/page?id=projects&item=${id}`)).json()).toMatchObject({ card: { about: { text: "记账的小程序", by: "主人" } } });
  const view = async () => (await state()).pages.find(page => page.id === "projects")?.view as ProjectsView | undefined;
  expect((await view())!.projects.map(one => [one.name, one.about])).toEqual([["moka", "记账的小程序"]]);
  await post("plug", { id: "projects", on: false });
  expect([await view(), (await (await get("/api/agents")).json()).projects]).toEqual([undefined, []]);
  await post("plug", { id: "projects", on: true });
  expect((await view())!.projects.length).toBe(1);
});

test("手动 Issue 的图片：按内容验图，保留顺序和原图，重启及清理后还能打开，未用的照旧过期", async () => {
  const { post, get, url, dir, state } = await open();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const upload = async (name: string, data = png) => {
    const form = new FormData();
    form.append("file", new File([data], name, { type: "image/png" }));
    const response = await fetch(url + "/api/upload", { method: "POST", headers: { origin: url }, body: form });
    expect(response.status).toBe(201);
    return (await response.json() as { id: string }).id;
  };
  const a = await upload("第一张.png"), b = await upload("第二张.png"), bad = await upload("假图.png", Buffer.from("不是图片"));
  const create = (files: unknown) => post("page", { id: "issues", act: "create", project: "~/甲", goal: "按钮颜色和截图相同", files });
  for (const files of [[a, bad], [a, crypto.randomUUID()], ["/tmp/私有文件"], [{ id: a }], Array(11).fill(a), a]) expect((await create(files)).status).toBe(409);
  expect(issuesOf(await state())).toEqual([]);
  expect((await create([b, a, b])).status).toBe(200);
  const left = await upload("没发出去.png");
  expect((await create([left])).status).toBe(409);
  const row = issuesOf(await state())[0];
  expect(row).toMatchObject({ imageCount: 2, status: "triage" });
  expect(JSON.stringify(row)).not.toContain(a);
  expect((await (await get("/api/page?id=issues&item=1")).json()).files).toEqual([{ id: b, name: "第二张.png" }, { id: a, name: "第一张.png" }]);
  await post("plug", { id: "issues", on: false });
  const past = (Date.now() - 2 * 86400000) / 1000;
  for (const id of [a, b, left]) utimesSync(join(dir, "uploads", id), past, past);
  await upload("新.png");
  expect((await get("/api/file/" + left)).status).toBe(404);
  await lab!.stop();
  const again = await open([], dir);
  await again.post("plug", { id: "issues", on: true });
  expect((await (await again.get("/api/page?id=issues&item=1")).json()).files).toHaveLength(2);
  const original = await again.get("/api/file/" + a);
  expect(original.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await original.arrayBuffer())).toEqual(png);
});

test("网页一次排十个，按编号派，只记一次主人操作", async () => {
  const { post, state } = await open();
  const ids = Array.from({ length: 10 }, (_, i) => i + 1);
  lab!.core.packages.find(p => p.id === "issues")!.outside!({ act: "create", issues: ids.map(id => plan(`第 ${id} 件`)) }, "本机");
  expect((await post("page", { id: "issues", act: "move", issues: [...ids].reverse(), to: "queued", from: "triage" })).status).toBe(200);
  const rows = issuesOf(await state());
  expect(rows.filter(one => one.status === "doing").map(one => one.id)).toEqual([1]);
  expect(rows.filter(one => one.status === "queued").map(one => one.id)).toEqual(ids.slice(1));
  const grants = lab!.core.store.all("select args from grants where action='move_issue'");
  expect(grants).toHaveLength(1);
  expect(JSON.parse(String(grants[0].args)).issues).toEqual(ids);
  expect(lab!.core.store.all("select text from journal where kind='turn' and text like '主人在网页上%'")).toHaveLength(1);
  // 别处已经开工，旧页面上的批量取消不能把活停了。
  expect((await post("page", { id: "issues", act: "move", issues: [1, 2], from: "triage", to: "cancelled" })).status).toBe(409);
});

test("混合排队共用一次倒数，分别说清推送、上线几个，撤销后能一起取消", async () => {
  const { post, state } = await open();
  lab!.core.packages.find(p => p.id === "issues")!.outside!({ act: "create", issues: [
    plan("甲"), plan("乙", { then: "push" }), plan("丙", { then: "deploy" }), plan("丁", { then: "push" }),
  ] }, "本机");
  const move = (to: string) => post("page", { id: "issues", act: "move", from: "triage", issues: [4, 2, 1, 3], to });
  await move("queued");
  const { waiting } = await state();
  expect(waiting).toHaveLength(1);
  expect(waiting[0].kind).toBe("countdown");
  expect(waiting[0].text.split("\n")[0]).toMatch(/4 个.*2 个.*推送.*1 个.*上线/);
  await post("cancel", { ref: waiting[0].ref });
  expect((await move("cancelled")).status).toBe(200);
  expect(issuesOf(await state()).filter(one => one.status === "cancelled")).toHaveLength(4);
});

test("完成、取消各翻过同一刻的前二十个，编号和标题直接查到老卡", async () => {
  const { post, get, state } = await open();
  const ids = Array.from({ length: 44 }, (_, i) => i + 1);
  lab!.core.packages.find(p => p.id === "issues")!.outside!({ act: "create", issues: ids.map(id => plan(`Web & #${id} 修复`)) }, "本机");
  for (const [status, group] of [["done", ids.slice(0, 22)], ["cancelled", ids.slice(22)]] as const) {
    expect((await post("page", { id: "issues", act: "move", issues: group, to: status })).status).toBe(200);
    const recent = issuesOf(await state()).filter(one => one.status === status);
    expect(recent).toHaveLength(20);
    const read = async (params: Record<string, string>) => {
      const item = "archive?" + new URLSearchParams({ status, ...params });
      return (await get("/api/page?id=issues&item=" + encodeURIComponent(item))).json();
    };
    const last = recent.at(-1)!;
    const older = await read({ at: String(last.at), id: String(last.id) });
    expect(older.more).toBe(false);
    expect([...recent, ...older.issues].map(one => one.id)).toEqual([...group].reverse());
    for (const q of [`#${group[0]}`, `web & #${group[0]} 修`]) {
      expect((await read({ q })).issues.map((one: { id: number }) => one.id)).toEqual([group[0]]);
    }
  }
});

test("看过程拿不到时，网页收到的是说得清的原因，不是空的", async () => {
  const { post, get, until } = await open();
  await post("page", { id: "issues", act: "create", project: "~/甲", goal: "修好", queue: true });
  await until(s => issuesOf(s)[0]?.status === "doing");
  const answer = await get(`/api/page?id=issues&item=${encodeURIComponent("run?issue=1&job=J1")}`);
  expect(answer.status).toBe(404);
  expect((await answer.json()).error).toContain("过程");
});
