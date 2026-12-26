import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeWeb, lab, openWeb as open } from "../exam/web.ts";
import type { Board } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import type { State } from "./state.ts";

/** 考题：能插能拔的插件、看板这一页、外面的 AI 提 issue 的那道门。 */
afterEach(closeWeb);

const plan = (title: string, more: object = {}) => ({ title, project: "/srv/甲", body: "改对\n验收标准：测试过", ...more });
const issuesOf = (state: State) => (state.pages.find(page => page.id === "issues")?.view as Board | undefined)?.issues ?? [];

test("看板：拖到排队就开始，做完推送的先倒数；详情点开才拿；拔掉就没这一页，再接上东西还在", async () => {
  const { post, get, state, until } = await open();
  const board = () => lab!.core.packages.find(pack => pack.id === "issues")!;
  board().outside!({ act: "create", by: "Codex", issues: [plan("修排序"), plan("发一版", { project: "/srv/乙", then: "push" })] }, "本机");
  expect(issuesOf(await state()).map(one => [one.ref, one.status])).toEqual([["I1", "triage"], ["I2", "triage"]]);
  expect((await post("page", { id: "issues", act: "move", issues: [1], to: "queued" })).status).toBe(200);
  await until(s => issuesOf(s)[0].status === "doing");
  expect((await (await get("/api/page?id=issues&item=I1")).json()).body).toContain("验收标准");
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
  expect([made.code, made.out.includes("I2 补测试")]).toEqual([0, true]);
  const [one] = (lab!.core.packages.find(pack => pack.id === "issues")!.page!.view() as Board).issues;
  expect(one).toMatchObject({ project: "~/代码/甲", by: "Codex" });
  expect((await run(["list"])).out).toContain("I1 修排序");
  expect((await run(["edit", "I1", "-"], JSON.stringify({ title: "改个名" }))).out).toContain("改个名");
  expect((await run(["show", "I1"])).out).toContain("会话 t-1");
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
