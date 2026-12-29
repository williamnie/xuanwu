import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Who } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { Projects } from "./book.ts";
import { type ProjectCard, projectsPackage, type ProjectsView } from "./projects.ts";

/** 项目插件的考题，见 projects.md。 */
let now: Bench | undefined;
const dirs: string[] = [];
afterEach(() => { now?.dispose(); now = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const MOKA = "github.com/me/moka";

async function open(o: { dir?: string } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "xuanwu-projects-"));
  if (!o.dir) dirs.push(dir);
  let book!: Projects;
  const most: Record<string, number> = {};
  const mine = now = await bench(clock => {
    book = new Projects(dir, { now: () => clock.now(), here: "本机", reserved: () => ["codex", "claude"] });
    return { packages: [projectsPackage({ book, now: () => clock.now(), machines: () => [{ name: "本机", online: true }, { name: "linux", online: true }], agents: () => [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }, { id: "hermes", name: "Hermes", models: false }], most: name => most[name] ?? 2, setMost: (name, count) => { most[name] = count; } })] };
  });
  const seen = (machine: string, ...repos: Array<[path: string, remote: string | null, ago?: number]>) => book.report(machine, "/home/me", repos.map(([path, remote, ago = 0]) => ({ path: `/home/me/${path}`, remote, usedAt: mine.clock.now() - ago })), book.folders(machine));
  const use = async (name: string, args: object) => ((await buildTools(mine.core).find(tool => tool.name === name)!.execute("", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  const say = async (from: Who, more: Parameters<Bench["turn"]>[2] = {}) => await mine.turn(from, "办这件", more);
  const page = () => mine.core.packages.find(one => one.id === "projects")!.page!;
  const view = () => page().view() as ProjectsView;
  const press = async (body: Record<string, unknown>) => { await page().press(body); await mine.settle(); };
  const names = () => book.list().map(one => one.name);
  const letters = () => mine.core.store.all<{ body: string }>("select body from inbox where who='feed' order by id").map(row => row.body);
  return { bench: mine, dir, book, most, seen, use, say, page, view, press, names, letters };
}

test("新项目库不建发布配置表，读取旧交付资料不会恢复设置入口", async () => {
  const lab = await open();
  lab.seen("本机", ["demo", null]);
  const id = lab.book.need("demo").id, ref = "refs/heads/main";
  expect(lab.book.releaseProfiles(id, ref)).toEqual([]);
  const db = new Database(join(lab.dir, "projects.db"), { readonly: true });
  try {
    expect(db.query("select 1 from sqlite_master where type='table' and name='release_profiles'").get()).toBeNull();
  } finally { db.close(); }
  expect("setReleaseProfile" in lab.book).toBe(false);
  expect("acknowledgeReleaseRisk" in lab.book).toBe(false);
});

test("旧项目保留发布记录供历史交付核对，项目页不展示也不能修改", async () => {
  const lab = await open();
  lab.seen("本机", ["demo", null]);
  const id = lab.book.need("demo").id, ref = "refs/heads/main";
  const spec = { remoteName: "origin", targetKey: "1".repeat(64), ref, trigger: "none" as const };
  const db = new Database(join(lab.dir, "projects.db"));
  try {
    db.run(`create table if not exists release_profiles (
      project_id integer, ref text, target_key text, environment text, revision integer, spec text,
      confirmed_by text, confirmed_at integer, risk_at integer, risk_by text)`);
    db.run("insert into release_profiles values (?,?,?,?,?,?,?,?,?,?)", [id, ref, spec.targetKey, "", 2, JSON.stringify(spec), "测试", 1, 1, "测试设备"]);
  } finally { db.close(); }
  lab.bench.dispose();
  const again = await open({ dir: lab.dir });
  const expected = [{ ...spec, projectId: id, revision: 2, riskAcknowledged: true }];
  expect(again.book.releaseProfiles(id, ref)).toEqual(expected);
  expect(again.book.releaseProfiles(id, "refs/heads/other")).toEqual([]);
  expect(again.page().show!(String(id))).toEqual({ card: {} });
  await expect(again.press({ act: "release_profile", project: id, profile: spec })).rejects.toThrow("项目页上没有这种事");
  expect(again.book.releaseProfiles(id)).toEqual(expected);
});

// —— 自动登记 ——

test("两台电脑上的同一个仓库是一个项目，两个目录；最近用过的在前", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", MOKA, 9000], ["code/site", "github.com/me/site", 100]);
  lab.seen("linux", ["work/moka-app", MOKA, 500]);
  expect(lab.names()).toEqual(["site", "moka"]);
  lab.seen("linux", ["work/moka-app", MOKA, 0]);
  expect(lab.names()).toEqual(["moka", "site"]);
  expect(lab.book.find("moka")!.places.map(one => `${one.machine}:${one.path}`)).toEqual(["linux:~/work/moka-app", "本机:~/code/moka"]);
});

test("重名的后来那个带上一级；跟 AI 重名的也让开；写名字、别名都认，不分大小写", async () => {
  const lab = await open();
  lab.seen("本机", ["a/web", "github.com/me/web"], ["b/web", "github.com/team/web"], ["codex", "github.com/openai/codex"], ["my app", null]);
  expect(lab.names().sort()).toEqual(["my-app", "openai-codex", "team-web", "web"]);
  await lab.say("owner");
  await lab.use("set_project", { project: "web", aliases: "官网、Landing" });
  for (const text of ["web", "WEB", "官网", "landing", "@web"]) expect(lab.book.find(text)?.name).toBe("web");
  expect(lab.book.find("没有这个")).toBeUndefined();
});

test("没有远程地址的单独算；后来加了，跟另一台上的并成一个，名片和设置不丢，原来的编号还找得到", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", null]);
  const first = lab.book.find("moka")!;
  await lab.say("owner");
  await lab.use("set_project", { project: "moka", about: "一个记账的小程序", agent: "codex" });
  lab.seen("linux", ["moka", MOKA]);
  expect(lab.book.list().length).toBe(2);
  lab.seen("本机", ["code/moka", MOKA]);
  const [one] = lab.book.list();
  expect([lab.book.list().length, one.places.length, one.agent, one.card.about?.text]).toEqual([1, 2, "codex", "一个记账的小程序"]);
  expect(lab.book.get(first.id).id).toBe(one.id);
});

test("目录挪走了，过后自己去掉，项目和名片还在；没报到的电脑不算没了", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", MOKA]);
  lab.seen("linux", ["moka", MOKA]);
  lab.seen("本机");
  expect(lab.book.find("moka")!.places.map(one => one.machine)).toEqual(["linux"]);
  lab.seen("linux");
  expect(lab.book.find("moka")!.places).toEqual([]);
  expect(() => lab.book.place("moka")).toThrow("没有能用的目录");
});

test("主人隐藏的不再出现，去掉的那份目录不会自己回来", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", MOKA], ["old/moka", MOKA], ["试着玩", null]);
  await lab.press({ act: "drop", project: lab.book.find("moka")!.id, machine: "本机", path: "~/old/moka" });
  await lab.press({ act: "set", project: lab.book.find("试着玩")!.id, set: { hidden: true } });
  lab.seen("本机", ["code/moka", MOKA], ["old/moka", MOKA], ["试着玩", null]);
  expect(lab.names()).toEqual(["moka"]);
  expect(lab.book.place("moka")).toEqual({ machine: "本机", project: "~/code/moka" });
  expect(lab.view().projects.find(one => one.name === "试着玩")!.hidden).toBe(true); // 页面上还找得回来
});

// —— 在哪做 ——

test("只在一台上，就在那台；两台都有又没定过，说清楚要先定；定了以后不再问；点名只管这一次", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", MOKA]);
  expect(lab.book.place("moka")).toEqual({ machine: "本机", project: "~/code/moka" });
  lab.seen("linux", ["moka", MOKA]);
  expect(() => lab.book.place("moka")).toThrow(/(?=.*本机)(?=.*linux).*还没定/s);
  expect(lab.book.place("moka", "linux")).toEqual({ machine: "linux", project: "~/moka" });
  expect(() => lab.book.place("moka")).toThrow();
  await lab.say("owner");
  expect(await lab.use("set_project", { project: "moka", machine: "linux" })).toContain("linux");
  expect(lab.book.place("moka")).toEqual({ machine: "linux", project: "~/moka" });
  expect(lab.book.place("moka", "本机").machine).toBe("本机");
  expect(() => lab.book.place("moka", "mini")).toThrow("mini 上没有 moka");
  expect(() => lab.book.place("没有这个")).toThrow("没有叫");
});

test("一台上有两份：定默认要说是哪个目录；默认的那份没了，不偷偷换一份", async () => {
  const lab = await open();
  lab.seen("linux", ["a/moka", MOKA], ["b/moka", MOKA]);
  await lab.say("owner");
  expect(await lab.use("set_project", { project: "moka", machine: "linux" })).toContain("~/a/moka");
  await lab.use("set_project", { project: "moka", machine: "linux", folder: "~/b/moka" });
  expect(lab.book.place("moka")).toEqual({ machine: "linux", project: "~/b/moka" });
  lab.seen("linux", ["a/moka", MOKA]);
  expect(() => lab.book.place("moka")).toThrow("不在了");
});

// —— 谁能改 ——

test("默认的 AI、模型、在哪做：主人说的直接改；别人引起的出卡，点了才算", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  await lab.say("owner");
  await lab.use("set_project", { project: "moka", agent: "@codex", model: "gpt-x", effort: "high" });
  expect(lab.book.how("本机", "~/moka")).toMatchObject({ agent: "codex", model: "gpt-x", effort: "high" });
  await lab.say("other");
  await lab.use("set_project", { project: "moka", agent: "claude" });
  const [card] = lab.bench.core.gate.open();
  expect([card.state, lab.book.find("moka")!.agent]).toEqual(["card", "codex"]);
  for (const part of ["moka", "Claude"]) expect(lab.bench.core.gate.preview(card)).toContain(part);
  lab.bench.core.gate.approve(card.id);
  await lab.bench.settle();
  // 换了 AI，原来那家的模型不跟过去。
  expect(lab.book.find("moka")).toMatchObject({ agent: "claude", model: null, effort: null });
});

test("定模型要一起定 AI；那家的模型这里定不了的说清楚；没装的 AI、没有的电脑不收", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  await lab.say("owner");
  for (const [args, word] of [[{ model: "gpt-x" }, "定用谁"], [{ agent: "hermes", model: "x" }, "Hermes"], [{ agent: "没这个" }, "没有"], [{ machine: "mini" }, "mini"], [{ new_name: "a b" }, "名字"], [{ new_name: "codex" }, "占了"], [{}, "没说要改"]] as const) expect(await lab.use("set_project", { project: "moka", ...args })).toContain(word);
  await lab.use("set_project", { project: "moka", agent: "codex", model: "gpt-x" });
  await lab.use("set_project", { project: "moka", agent: "none" });
  expect(lab.book.find("moka")).toMatchObject({ agent: null, model: null });
});

// —— 名片 ——

test("玄武起草要写从哪看来的；主人写过的它盖不掉，变成建议；主人收下才换，不要的不再提", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  await lab.say("other");
  await lab.use("draft_project", { project: "moka", from: "README", envs: "测试 https://test.example" });
  const card = () => (lab.page().show!(String(lab.book.find("moka")!.id)) as { card: ProjectCard }).card;
  expect(card().envs).toMatchObject({ text: "测试 https://test.example", by: "玄武", from: "README" });
  await lab.use("draft_project", { project: "moka", from: "小王说的", envs: "测试 https://t2.example" });
  expect(card().envs!.text).toContain("t2");
  const { id } = lab.book.find("moka")!;
  await lab.press({ act: "set", project: id, set: { envs: "正式 https://www.example" } });
  expect(card().envs).toMatchObject({ by: "主人", text: "正式 https://www.example" });
  await lab.say("other");
  expect(await lab.use("draft_project", { project: "moka", from: "小李说的", envs: "正式 https://坏的.example" })).toContain("建议");
  expect(card().envs).toMatchObject({ text: "正式 https://www.example", hint: { text: "正式 https://坏的.example", from: "小李说的" } });
  expect(lab.view().projects[0].hints).toBe(1);
  await lab.press({ act: "hint", project: id, field: "envs", take: false });
  await lab.say("other");
  await lab.use("draft_project", { project: "moka", from: "小李说的", envs: "正式 https://坏的.example" });
  expect(card().envs!.hint).toBeUndefined();
  await lab.use("draft_project", { project: "moka", from: "部署脚本", envs: "正式 https://new.example" });
  await lab.press({ act: "hint", project: id, field: "envs", take: true });
  expect(card().envs).toMatchObject({ text: "正式 https://new.example", by: "主人" });
  expect(await lab.use("draft_project", { project: "moka", envs: "x" })).toMatch(/from|从哪/);
});

test("像密钥的盖掉再记；附给代码 AI 的名片写明来源，不带谁负责什么", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  await lab.say("other");
  await lab.use("draft_project", { project: "moka", from: "部署脚本", deploy: "跑 deploy.sh，TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789", people: "小王 管后端", notes: "别动 legacy 目录" });
  const { card } = lab.book.how("本机", "~/moka")!;
  for (const part of ["deploy.sh", "legacy", "部署脚本"]) expect(card).toContain(part);
  for (const part of ["ghp_abc", "小王"]) expect(card).not.toContain(part);
});

test("新登记、最近在用、名片空着的，请玄武起草：隔半小时一个，一天三个，一个只请一次", async () => {
  const lab = await open();
  lab.seen("本机", ["a", null], ["b", null], ["c", null], ["d", null], ["很久没用", null, 9 * 86_400_000]);
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i += 10) await lab.bench.pass(600); };
  await lab.bench.pass(61);
  expect(lab.letters().filter(text => text.includes("名片")).length).toBe(1);
  await pass(20);
  expect(lab.letters().length).toBe(1);
  await pass(120);
  expect(lab.letters().length).toBe(3);
  expect(lab.letters().join()).not.toContain("很久没用");
  await pass(24 * 60);
  expect(lab.letters().filter(text => text.includes("名片")).length).toBe(4);
});

// —— 玄武看得到 ——

test("眼前情况里有项目：名字、别名、在哪、谁做；多的只列名字；翻一个看得到全部", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA, 0], ...Array.from({ length: 12 }, (_, i): [string, null, number] => [`p${i}`, null, 1000 + i]));
  lab.seen("linux", ["moka", MOKA]);
  await lab.say("owner");
  await lab.use("set_project", { project: "moka", machine: "linux", agent: "codex", aliases: "记账", about: "记账的小程序" });
  const text = viewText(lab.bench.core, await lab.say("owner"));
  const row = text.split("\n").find(line => line.includes("moka（"))!;
  for (const part of ["记账", "默认 linux", "codex", "记账的小程序"]) expect(row).toContain(part);
  expect(text).toContain("p11");
  const full = await lab.use("look_projects", { project: "记账" });
  for (const part of ["~/moka", "本机", "linux", "记账的小程序"]) expect(full).toContain(part);
  expect(await lab.use("look_projects", {})).toContain("p11");
});

test("主人的话里 @ 了项目，信上补一句是哪个、在哪、名片；没 @ 的、@ 的是 AI 的不补", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA], ["site.js", null]);
  await lab.say("owner");
  await lab.use("set_project", { project: "moka", aliases: "记账", notes: "别动 legacy 目录" });
  const note = (text: string) => { lab.bench.core.ownerSays(text, "手机"); return lab.bench.core.store.get<{ note: string | null }>("select note from inbox where who='owner' order by id desc")!.note ?? ""; };
  for (const text of ["@moka 登录页改一下", "让@记账改一下登录页", "看看 @MOKA，还有别的"]) expect(note(text)).toContain("别动 legacy 目录");
  expect(note("@site.js 改一下")).toContain("site.js");
  for (const text of ["@codex 改一下", "moka 改一下", "发给 a@moka.com"]) expect(note(text)).toBe("");
});

test("页面：看得到在哪、谁做、几个建议；改名、定默认、每台同时几个；请玄武起草", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  lab.seen("linux", ["moka", MOKA]);
  const { id } = lab.book.find("moka")!;
  await lab.press({ act: "set", project: id, set: { new_name: "记账", machine: "linux", folder: "~/moka", agent: "codex", model: "gpt-x" } });
  expect(lab.view().projects[0]).toMatchObject({ name: "记账", place: { machine: "linux", path: "~/moka" }, agent: "codex", model: "gpt-x" });
  await lab.press({ act: "most", machine: "linux", count: 4 });
  expect(lab.view().machines).toEqual([{ name: "本机", online: true, most: 2 }, { name: "linux", online: true, most: 4 }]);
  for (const count of [0, 9, "x"]) await expect(lab.press({ act: "most", machine: "linux", count })).rejects.toThrow("1 到 8");
  await lab.press({ act: "draft", project: id });
  expect(lab.letters().at(-1)).toContain("记账");
  await expect(lab.press({ act: "炸掉", project: id })).rejects.toThrow();
});

test("重启、拔掉再接上，记的都还在", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  await lab.say("owner");
  await lab.use("set_project", { project: "moka", agent: "codex", about: "记账" });
  const again = new Projects(lab.dir, { now: () => 0, here: "本机", reserved: () => [] });
  expect(again.find("moka")).toMatchObject({ agent: "codex", card: { about: { text: "记账" } } });
});

test("说到不认识的项目，当场扫一次再找；一直没有的，不会说一次扫一次", () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-look-"));
  let at = 1_000_000, looked = 0;
  const book: Projects = new Projects(dir, { now: () => at, here: "本机", reserved: () => [], look: () => { looked++; if (at > 1_000_000) book.report("本机", "/home/me", [{ path: "/home/me/code/moka", remote: null, usedAt: at }], []); } });
  try {
    for (let i = 0; i < 5; i++) expect(() => book.need("moka")).toThrow();
    expect(looked).toBe(1);
    at += 60_000;
    expect(book.need("moka").name).toBe("moka");
    expect(book.need("moka").name).toBe("moka");
    expect(looked).toBe(2);
  } finally { book.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("手动指定另一个仓库副本时按远程地址合并，保留原名、名片和默认位置，不接管冲突目录", async () => {
  const lab = await open();
  lab.seen("本机", ["code/moka", MOKA]);
  const original = lab.book.need("moka");
  lab.book.set(original.id, { machine: "本机", about: "原名片" });
  const other = { path: "~/work/moka", remote: MOKA };
  expect(() => lab.book.register("linux", other, "新名字")).toThrow();
  expect(lab.book.get(original.id).places).toHaveLength(1);
  const added = lab.book.register("linux", other, "");
  expect(added.id).toBe(original.id);
  expect(added.card.about?.text).toBe("原名片");
  expect(lab.book.place(added.id)).toEqual({ machine: "本机", project: "~/code/moka" });
  expect(lab.book.place(added.id, "linux").project).toBe("~/work/moka");
  expect(() => lab.book.register("linux", other, "")).toThrow();
  expect(() => lab.book.register("本机", { path: "~/new", remote: null }, "Codex")).toThrow();
  expect(lab.names()).toEqual(["moka"]);
});

test("旧项目库升级后自动发现的目录仍按老规则移除，手动目录只有明确检查过才能移除", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-legacy-places-"));
  dirs.push(dir);
  const { Database } = await import("bun:sqlite");
  const old = new Database(join(dir, "projects.db"), { create: true });
  old.run("create table places (machine text not null, path text not null, project integer not null, used integer not null, off integer not null default 0, primary key(machine, path))");
  old.close();
  const { book, seen } = await open({ dir });
  seen("本机", ["code/auto", null]);
  book.register("本机", { path: "~/other", remote: null }, "其他");
  const folders = book.folders("本机");
  book.report("本机", "/home/me", [], folders);
  expect(book.folders("本机")).toEqual(["~/other"]);
  book.report("本机", "/home/me", [], folders, book.manualFolders("本机"));
  expect(book.folders("本机")).toEqual([]);
});

test("手动添加能一次写入执行位置、助手及常用资料，派活和重开都读到同一份", async () => {
  const lab = await open();
  const result = await lab.page().press({ act: "add", machine: "linux", folder: "~/work/shop", name: "shop",
    defaults: { agent: "codex", model: "example-model", effort: "high", speed: "fast", about: "小店", aliases: "商店、商城", makeDefault: true } });
  const id = Number(result?.created);
  const expected = { agent: "codex", model: "example-model", effort: "high", speed: "fast" };
  expect(lab.book.get(id)).toMatchObject({ ...expected, place: { machine: "linux", path: "~/work/shop" }, aliases: ["商店", "商城"] });
  expect(lab.book.how("linux", "~/work/shop")).toMatchObject(expected);
  expect(lab.book.need("商店").card.about?.text).toBe("小店");
  expect(lab.view().projects[0]).toMatchObject(expected);
  const reopened = new Projects(lab.dir, { now: Date.now, here: "本机", reserved: () => [] });
  try { expect(reopened.get(id)).toMatchObject(expected); } finally { reopened.close(); }
});

test("添加时不能带不适用的模型和速度，也不能用配置改写别的项目；失败不留半张名片", async () => {
  const lab = await open();
  const add = (defaults: unknown) => lab.press({ act: "add", machine: "本机", folder: "~/test", defaults });
  for (const defaults of [null, [], { hidden: true }, { folder: "/other" }, { machine: "linux" }, { makeDefault: "true" },
    { model: "x" }, { agent: "missing" }, { agent: "hermes", model: "x" }, { agent: "claude", speed: "fast" },
    { agent: "codex", effort: "invalid" }, { agent: "codex", speed: "invalid" }]) {
    await expect(add(defaults)).rejects.toThrow();
    expect(lab.names()).toEqual([]);
  }
  await add({ agent: "claude", about: "介绍" });
  const one = lab.book.need("test");
  await lab.press({ act: "set", project: one.id, set: { machine: "本机", folder: "~/test", agent: "codex", model: "custom", effort: "high", speed: "standard" } });
  expect(lab.book.get(one.id)).toMatchObject({ place: { machine: "本机", path: "~/test" }, agent: "codex", model: "custom", effort: "high", speed: "standard" });
  await lab.press({ act: "set", project: one.id, set: { agent: "claude", machine: "none" } });
  expect(lab.book.get(one.id)).toMatchObject({ place: null, agent: "claude", model: null, effort: null, speed: null });
});

test("添加已有仓库的副本不能顺带覆盖项目配置", async () => {
  const lab = await open();
  lab.seen("本机", ["moka", MOKA]);
  const id = lab.book.need("moka").id;
  lab.book.set(id, { agent: "codex", model: "custom" });
  expect(() => lab.book.register("linux", { remote: MOKA, path: "~/moka" }, "", { agent: "claude" })).toThrow();
  expect(lab.book.get(id)).toMatchObject({ agent: "codex", model: "custom" });
  expect(lab.book.get(id).places).toHaveLength(1);
});

test("执行电脑以实际报告的 Agent 为准，未安装的不能设成默认", async () => {
  const { checkExecution, projectAgents } = await import("./execution.ts");
  const agents = projectAgents(["本机", "linux"], machine => machine === "linux"
    ? [{ id: "claude", name: "Claude" }] : [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }]);
  expect(agents.map(row => [row.id, row.machines])).toEqual([["codex", ["本机"]], ["claude", ["本机", "linux"]]]);
  expect(() => checkExecution({ agent: "codex" }, agents, undefined, "linux")).toThrow("所选电脑");
  expect(() => checkExecution({ machine: "linux" }, agents, "codex", "linux")).toThrow("所选电脑");
  expect(() => checkExecution({ agent: "claude" }, agents, undefined, "linux")).not.toThrow();
});
