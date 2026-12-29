import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeWeb, dirs, lab, openWeb } from "../exam/web.ts";
import { buildTools } from "../tools.ts";
import { startNode } from "../packages/node/node.ts";
import { newCode } from "./browsers.ts";
import type { Board } from "../packages/issues/issues.ts";

afterEach(closeWeb);

test("网页手动添加项目：不用先开会话，能点名、建单，重启后还在，不会派活", async () => {
  const { post, get, state, dir } = await openWeb();
  const request = { id: "projects", act: "add", machine: "本机", folder: "~/代码//测试目录/", name: "记账" };
  const add = await post("page", request);
  expect(add.status).toBe(200);
  const { created } = await add.json();
  expect(created).toBeGreaterThan(0);
  expect(lab!.projects.place(created)).toEqual({ machine: "本机", project: "~/代码/测试目录" });
  expect((await (await get("/api/agents")).json()).projects).toContainEqual(expect.objectContaining({ id: "记账" }));
  expect(buildTools(lab!.core).some(tool => tool.name === "add_project_by_hand")).toBe(false);
  expect((await post("page", { id: "issues", act: "create", project: "记账", goal: "增加报表" })).status).toBe(200);
  const s = await state();
  expect((s.pages.find(p => p.id === "issues")!.view as Board).issues[0].projectId).toBe(created);
  expect(s.jobs).toEqual([]);
  expect((await post("page", request)).status).toBe(409);
  await lab!.stop();
  await openWeb([], dir);
  expect(lab!.projects.get(created).name).toBe("记账");
});

test("目录名可作默认名；冲突、相对路径、跨目录、别的电脑和额外字段不落库", async () => {
  const { post } = await openWeb();
  const add = (patch: object) => post("page", { id: "projects", act: "add", machine: "本机", folder: "~/demo", ...patch });
  expect((await add({})).status).toBe(200);
  const book = lab!.projects;
  book.set(book.need("demo").id, { aliases: "别名", hidden: true });
  for (const patch of [{ folder: "~/new", name: "别名" }, { folder: "~/new", name: "DEMO" }, { name: "改名" },
    { name: "有 空格", folder: "~/new" }, { machine: "未知电脑" }, { folder: "../foo" }, { folder: "/" },
    { folder: "~/code/../foo" }, { folder: "~" }, { folder: "~other/foo" }, { folder: "/a\nb" },
    { folder: "~/new", remote: "a/b" }, { folder: "~/new", agent: "codex" }]) {
    expect((await add(patch)).status, JSON.stringify(patch)).toBe(409);
  }
  expect(book.all().map(p => [p.name, p.hidden])).toEqual([["demo", true]]);
});

test("真实路径检查用临时 HOME：普通目录经过巡查仍在，文件、不存在、隐藏目录和指向隐藏目录的链接不能加", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-folder-")));
  dirs.push(home);
  mkdirSync(join(home, "普通目录"));
  mkdirSync(join(home, ".hidden"));
  symlinkSync(join(home, ".hidden"), join(home, "link"));
  writeFileSync(join(home, "file"), "demo");
  const { post } = await openWeb([], join(home, ".hub"), true, home);
  const add = (folder: string) => post("page", { id: "projects", act: "add", machine: "本机", folder });
  for (const folder of ["~/file", "~/missing", "~/.hidden", "~/link", home]) expect((await add(folder)).status).toBe(409);
  expect((await add(join(home, "普通目录"))).status).toBe(200);
  expect((await add("~/普通目录/")).status).toBe(409);
  expect(lab!.projects.place("普通目录").project).toBe("~/普通目录");
  expect(lab!.projects.all()).toHaveLength(1);
});

test("网页项目只展示项目资料，不再提供推送和上线的配置入口", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-project-")));
  dirs.push(home);
  mkdirSync(join(home, "demo"));
  const { post, get } = await openWeb([], join(home, ".hub"), true, home);
  const add = await post("page", { id: "projects", act: "add", machine: "本机", folder: "~/demo" });
  expect(add.status).toBe(200);
  const { created: project } = await add.json();
  const detail = await get(`/api/page?id=projects&item=${project}`);
  expect(detail.status).toBe(200);
  expect(await detail.json()).toEqual({ card: lab!.projects.get(project).card });
  for (const act of ["release_target", "release_profile"]) {
    const old = await post("page", { id: "projects", act, project, remoteName: "origin" });
    expect(old.status).toBe(409);
    expect(await old.json()).toEqual({ error: "项目页上没有这种事" });
  }
});

test("手动添加走选中的执行端，不能把本机同名目录当成远端，远端拒绝的目录也不能加", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-add-node-")));
  dirs.push(root);
  for (const path of ["hub", "near/local", "far/demo", "far/blocked", "node"]) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, "node/settings.json"), JSON.stringify({ files: { block: ["~/blocked"] } }));
  const web = await openWeb([], join(root, "hub"), true, join(root, "near"));
  const pair = await web.post("pair", { kind: "node", name: "linux", code: newCode(web.dir) });
  expect(pair.status).toBe(200);
  const { searchParams } = new URL((await pair.json()).uri);
  symlinkSync(join(root, "far"), join(root, "far-home"));
  const far = await startNode({ home: join(root, "far-home"), dir: join(root, "node"), coders: () => [],
    hub: "http://127.0.0.1:" + new URL(searchParams.get("hub")!).port, token: searchParams.get("token")!,
    isolate: async () => false, log: () => undefined });
  try {
    await web.until(s => s.devices.some(one => one.name === "linux" && one.online));
    const add = (folder: string) => web.post("page", { id: "projects", act: "add", machine: "linux", folder });
    expect((await add("~/local")).status).toBe(409);
    expect((await add("~/blocked")).status).toBe(409);
    expect((await add("~/demo")).status).toBe(200);
    expect(lab!.projects.place("demo")).toEqual({ machine: "linux", project: "~/demo" });
  } finally { await far.stop(); }
}, 20000);

test("项目表单使用服务提供的 Agent 名单，添加后状态与派活默认值一致", async () => {
  const { fauxBrain } = await import("../exam/faux.ts");
  const { startLab } = await import("./server.ts");
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-project-options-"));
  dirs.push(dir);
  const web = await startLab({ dir, home: dir, port: 0, brain: (await fauxBrain()).brain,
    agents: () => [{ id: "codex", name: "Codex" }, { id: "terminal", name: "Terminal", models: false }] });
  try {
    const view = async () => (await (await fetch(web.url + "/api/state")).json()).pages.find((one: { id: string }) => one.id === "projects").view;
    expect((await view()).canAddWithDefaults).toBe(true);
    expect((await view()).agents).toEqual([{ id: "codex", name: "Codex", models: true }, { id: "terminal", name: "Terminal", models: false }]);
    const response = await fetch(web.url + "/api/page", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "projects", act: "add", machine: "本机", folder: "~/shop", defaults: { agent: "codex", effort: "high", makeDefault: true } }) });
    expect(response.status).toBe(200);
    expect((await view()).projects[0]).toMatchObject({ agent: "codex", effort: "high", place: { machine: "本机", path: "~/shop" } });
    expect(web.projects.how("本机", "~/shop")?.effort).toBe("high");
  } finally { await web.stop(); }
});
