import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeWeb, dirs, lab, openWeb } from "../exam/web.ts";
import { buildTools } from "../tools.ts";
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
