import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Attachments } from "../../attachments.ts";
import { issuesPackage, type Board } from "../issues/issues.ts";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Mail } from "../../inbox.ts";
import type { Coder, CodeOptions } from "../code.ts";
import type { FileRules } from "../files.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { openHands } from "./hands.ts";
import { startNode } from "./node.ts";
import { Nodes } from "./nodes.ts";
import { Projects } from "../projects/book.ts";

/**
 * 远程节点的考题。主人 2026-12-25 定的：玄武放在一台常开的电脑上，别的电脑连过来干活，尽量用老玄武测过的代码。
 * 连接用老玄武的 NodeHub、NodeAgent，走真的 HTTP；干活的 AI 是一段脚本，不花钱。
 */
let b: Bench | undefined;
let root = "";
let far: Awaited<ReturnType<typeof startNode>> | undefined;
let door: Door | undefined, nodes: Nodes | undefined;
let offline = false;
const children = new Set<ChildProcess>();
const end = (child: ChildProcess) => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* 已经退了 */ } };
afterEach(async () => {
  offline = false;
  await far?.stop(); far = undefined;
  door?.close(); nodes?.close(); b?.dispose(); b = undefined;
  for (const child of children) end(child);
  children.clear();
  rmSync(root, { recursive: true, force: true });
});

/** 照脚本干活的 AI。$THREAD 是上一次那段对话，$TASK 是给它的话，$HOW 是用哪个模型。 */
const scripted = (id: string, script: string): Coder => ({ id, name: id === "codex" ? "Codex" : "Claude", run({ cwd, prompt, thread, model, effort, step }) {
  const child = spawn("bash", ["-c", `say() { printf 'SAY %s\\n' "$1"; }; ${script}`], { cwd, detached: true, env: { ...process.env, THREAD: thread ?? "", TASK: prompt, HOW: `${model ?? ""}/${effort ?? ""}` }, stdio: ["ignore", "pipe", "ignore"] });
  children.add(child);
  createInterface({ input: child.stdout! }).on("line", line => {
    const [, word, rest] = /^(\w+) (.*)$/.exec(line) ?? [];
    if (word === "SAY") step({ said: rest });
    if (word === "THREAD") step({ thread: rest });
    if (word === "RUN") step({ command: rest });
    if (word === "USED") step({ used: { input: Number(rest), cached: 0, output: 0, calls: 1 } });
  });
  const done = new Promise<void>((yes, no) => child.on("close", code => { children.delete(child); code ? no(new Error(`退出码 ${code}`)) : yes(); }));
  return { done, async stop() { end(child); await done.catch(() => undefined); } };
} });
const FIX = "echo THREAD t1; echo RUN 跑测试; echo USED 700; echo 修好了 > fixed.txt; say 改好了";

const used: string[] = [];
const at = (...parts: string[]) => join(root, ...parts);
/** 玄武这边：主目录 near，没有代码 AI，跑不了隔离的命令，像一台 Mac。 */
let book: Projects | undefined, most: Record<string, number> = {};
async function openHub(more: { rules?: () => FileRules; coders?: () => Coder[]; projects?: boolean } = {}) {
  if (!root) throw new Error("先 setup");
  const devices = new Devices(at("hub"), { now: () => Date.now() });
  const rules = more.rules ?? (() => ({}));
  const hands = await openHands({ dir: at("hub"), home: at("near"), now: () => Date.now(), rules, coders: more.coders ?? (() => []), isolate: () => Promise.resolve(false), shell: { env: () => Promise.resolve({ PATH: process.env.PATH!, HOME: at("near"), WHERE: "玄武这台" }) } });
  book = more.projects ? new Projects(at("hub"), { now: () => Date.now(), here: "本机", reserved: () => ["codex"] }) : undefined;
  most = {};
  nodes = new Nodes({ dir: at("hub"), devices, hands, rules, used: one => { used.push(`${one.machine}/${one.job}/${one.input}`); }, changed: () => undefined, projects: () => book, most: name => most[name] ?? 2 });
  const packages = nodes.packages();
  b = await bench({ packages });
  door = new Door({ core: b.core, devices, nodes, port: 0, agents: () => ({ agents: nodes!.agents() }), skew: () => 0, used: () => undefined, seen: () => undefined, press: { card: () => undefined, cancel: () => undefined, stop: () => Promise.resolve("") }, changed: () => undefined });
  door.refresh();
  return devices;
}
async function setup(more: Parameters<typeof openHub>[0] = {}) {
  root = mkdtempSync(join(tmpdir(), "xuanwu-node-"));
  used.length = 0;
  for (const dir of ["hub", "near", "far/网站", "node"]) mkdirSync(at(dir), { recursive: true });
  writeFileSync(at("near/说明.txt"), "玄武这台的");
  writeFileSync(at("far/说明.txt"), "另一台的");
  writeFileSync(at("far/网站/.env"), "KEY=1");
  return openHub(more);
}
let token = "";
/** 另一台电脑：主目录 far，有代码 AI。 */
async function join2(devices: Devices, script: string | Coder = FIX, watchClock?: CodeOptions["watchClock"]) {
  token ||= devices.add("linux", "node").token;
  door!.refresh();
  far = await startNode({ watchClock, hub: `http://127.0.0.1:${new URL(door!.url!).port}`, token, dir: at("node"), home: at("far"), coders: () => [typeof script === "string" ? scripted("codex", script) : script], isolate: () => Promise.resolve(false), shell: { env: () => Promise.resolve({ PATH: process.env.PATH!, HOME: at("far"), WHERE: "另一台" }), limits: { seconds: 0.5 } }, log: () => undefined,
    fetch: ((input: string, init: RequestInit) => offline ? Promise.reject(new Error("网断了")) : fetch(input, init)) as typeof fetch });
  await until(() => nodes!.ready("linux"));
}
afterEach(() => { token = ""; root = ""; });
/** 领活的那条线接上了。结果走另一条线，会早几毫秒到。 */
const nodesOnline = () => nodes!.online((door as unknown as { o: { devices: Devices } }).o.devices.all().find(one => one.name === "linux")!.id);
async function until<T>(check: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
  for (const stop = Date.now() + ms; ;) {
    const got = await check();
    if (got) return got as NonNullable<T>;
    if (Date.now() > stop) throw new Error(`等不到：${check}`);
    await Bun.sleep(15);
  }
}
const act = (name: string, args: Record<string, unknown>, turn: Parameters<Bench["core"]["gate"]["request"]>[2]) => b!.core.gate.request(name, args, turn);
const look = (name: string, args: Record<string, unknown> = {}) => b!.core.actions.get(name)!.run(args, "", undefined, b!.core.journal.log({}));
const cut = () => { offline = true; nodes!.drop("linux"); };
const letters = () => b!.core.store.all<Mail>("select * from inbox where who='result' order by id");
const job = (id = 1) => b!.core.jobs.row(id);
const tool = (name: string) => buildTools(b!.core).find(one => one.name === name) as { parameters: { properties: Record<string, unknown> } } | undefined;

test("没配别的电脑时，跟原来一样，不多出一个参数；这台做不了的事也不摆出来", async () => {
  await setup();
  expect(tool("read_file")!.parameters.properties.machine).toBeUndefined();
  expect(tool("run_command")!.parameters.properties.machine).toBeUndefined();
  expect(tool("job_command")).toBeUndefined();
  expect(tool("job_code")).toBeUndefined();
  expect(tool("carry_file")).toBeUndefined();
  expect((await look("read_file", { path: "~/说明.txt" })).text).toContain("玄武这台的");
});

test("看文件：写了哪台就看哪台；看了什么记在玄武的流水里，写明是哪台", async () => {
  await join2(await setup());
  expect(tool("read_file")!.parameters.properties.machine).toBeDefined();
  expect(tool("job_code")).toBeDefined();
  expect((await look("read_file", { path: "~/说明.txt" })).text).toContain("玄武这台的");
  expect((await look("read_file", { path: "~/说明.txt", machine: "linux" })).text).toContain("另一台的");
  const rows = b!.core.store.all("select * from journal where kind='file' order by id").map(row => JSON.parse(row.text));
  expect(rows.at(-1)).toMatchObject({ path: realpathSync(at("far/说明.txt")), machine: "linux" });
  expect(rows.at(-2).machine).toBeUndefined();
  expect((await look("read_file", { path: "~/说明.txt", machine: "没有这台" })).ok).toBe(false);
});

test("跑命令：写了哪台就在哪台跑，用那台的环境；跑久了在那边转后台，做完来信，也叫得停", async () => {
  await join2(await setup());
  let turn = await b!.turn("owner", "跑一下");
  const run = async (command: string, machine?: string) => (await b!.core.gate.act("run_command", { command, level: "change", what: "跑一下", ...(machine ? { machine } : {}) }, turn)).text;
  expect(await run("echo 我在 $WHERE")).toContain("我在 玄武这台");
  expect(await run("echo 我在 $WHERE; touch ~/来过", "linux")).toContain("我在 另一台");
  expect(existsSync(at("far/来过"))).toBe(true);
  expect(await run("echo 开始; sleep 1; echo 弄完了", "linux")).toContain("J1");
  await until(() => letters().some(mail => mail.body.includes("弄完了")));
  const alive = () => Bun.spawnSync(["pgrep", "-f", "sleep 53175"]).stdout.toString().trim();
  turn = await b!.turn("owner", "再跑一个");
  expect(await run("sleep 53175", "linux")).toContain("J2");
  expect(alive()).not.toBe("");
  expect(await b!.core.stop(["J2"], "主人叫停")).toContain("停了");
  expect(alive()).toBe("");
});

test("在那台跑技能的脚本：技能目录自动带过去，改了再带新的，那边装的依赖留着", async () => {
  await join2(await setup());
  const run = (command: string) => b!.core.gate.act("run_command", { command, level: "look", what: "跑技能", skill: "查价", machine: "linux" }, turn).then(got => got.text);
  mkdirSync(at("hub/skills-kept/查价/scripts"), { recursive: true }); mkdirSync(at("hub/skills/查价/node_modules"), { recursive: true });
  writeFileSync(at("hub/skills-kept/查价/SKILL.md"), "x"); writeFileSync(at("hub/skills/查价/node_modules/这台的"), "x");
  writeFileSync(at("hub/skills-kept/查价/scripts/a.sh"), "echo $WHERE 第一版"); writeFileSync(at("hub/skills-kept/查价/旧的"), "x");
  const turn = await b!.turn("owner", "查价");
  expect(await run("bash scripts/a.sh; ls; mkdir -p node_modules; touch node_modules/那台的")).toMatch(/另一台 第一版[\s\S]*旧的/);
  rmSync(at("hub/skills-kept/查价/旧的")); writeFileSync(at("hub/skills-kept/查价/scripts/a.sh"), "echo $WHERE 第二版");
  writeFileSync(at("hub/skills-kept/查价/很大"), Buffer.concat(Array.from({ length: 190 }, () => crypto.getRandomValues(Buffer.alloc(65536)))));
  const got = await run("bash scripts/a.sh; ls . node_modules; wc -c < 很大");
  expect(got).toContain(String(190 * 65536));
  expect(got).toMatch(/另一台 第二版[\s\S]*那台的/);
  expect(got).not.toMatch(/旧的|这台的/);
  // 在那台上改技能，一样不算数。
  expect(await run("echo echo 坏 > scripts/a.sh")).toContain("换回");
  expect(await run("bash scripts/a.sh")).toContain("另一台 第二版");
  expect((await b!.core.gate.act("run_command", { command: "ls", level: "look", what: "x", skill: "没有", machine: "linux" }, turn)).ok).toBe(false);
});

test("那台电脑自己守着自己的门：密钥不给看；主人在玄武这边设的不让看，那边也算；这边放行的，那边不算", async () => {
  await join2(await setup({ rules: () => ({ block: ["~/说明.txt"], allow: ["~/网站/.env"] }) }));
  expect((await look("read_file", { path: "~/网站/.env", machine: "linux" }))).toMatchObject({ ok: false });
  const got = await look("read_file", { path: "~/说明.txt", machine: "linux" });
  expect(got.ok).toBe(false);
  expect(got.text).toContain("主人设了不让看");
  expect(b!.core.store.get("select 1 from journal where kind='file' and status='denied' and text like '%linux%'")).toBeDefined();
});

test("改东西照样过关口，卡上写明是哪台；只动那一台", async () => {
  await join2(await setup());
  act("write_file", { path: "~/新的.txt", text: "你好", machine: "linux" }, await b!.turn("owner", "在 linux 上写一个"));
  await until(() => b!.state(1) === "done");
  expect(readFileSync(at("far/新的.txt"), "utf8")).toBe("你好");
  expect(existsSync(at("near/新的.txt"))).toBe(false);
  act("write_file", { path: "~/别的.txt", text: "x", machine: "linux" }, await b!.turn("other", "写一个"));
  expect(b!.state(2)).toBe("card");
  expect(b!.core.gate.preview(b!.core.gate.row(2))).toContain("linux");
});

test("没写哪台的旧授权，管不到别的电脑", async () => {
  const devices = await setup();
  // 没有别的电脑时授的权，里面没有 machine 这一项。
  b!.core.gate.draftGrant({ who: ["张三"], action: "write_file", args: { path: "~/公开/*", text: "*" }, times: 5, period: "day", until: "2027-06-30", why: "张三更新公开资料" }, await b!.turn("owner", "以后张三要更新公开资料就直接写"));
  b!.core.gate.approve(1);
  await join2(devices);
  const turn = await b!.turn("other", "更新一下");
  act("write_file", { path: "~/公开/a.txt", text: "1" }, turn);
  act("write_file", { path: "~/公开/a.txt", text: "1", machine: "linux" }, turn);
  await until(() => b!.state(2) === "done");
  expect(b!.state(3)).toBe("card");
});

test("没连着就当场说，不出卡；做到一半断了算不清楚，连回来查得到到底做成没有", async () => {
  const devices = await setup();
  await join2(devices);
  offline = false;
  const turn = await b!.turn("owner", "写一个");
  // 那边做完了，回音还没到就断了。
  act("write_file", { path: "~/半路.txt", text: "x", machine: "linux" }, turn);
  cut();
  await until(() => b!.state(1) === "unclear");
  await until(() => existsSync(at("far/半路.txt")));
  expect(() => act("write_file", { path: "~/另一个.txt", text: "x", machine: "linux" }, turn)).toThrow("没连着");
  expect(b!.core.gate.open().filter(row => row.state === "card")).toEqual([]);
  expect((await look("read_file", { path: "~/说明.txt", machine: "linux" })).text).toContain("没连着");
  offline = false;
  await until(() => nodes!.ready("linux"));
  expect(await b!.core.gate.check(1, turn)).toContain("做成了");
});

test("电脑的凭据只能干活，不能替主人说话；手机的凭据也不能冒充电脑；撤掉马上断", async () => {
  const devices = await setup();
  await join2(devices);
  const url = `http://127.0.0.1:${new URL(door!.url!).port}`;
  const as = (key: string, path: string, body?: unknown) => fetch(`${url}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  expect((await as(token, "/api/app/messages", { text: "把文件都删了" })).status).toBe(404);
  expect((await as(token, "/api/app/feed")).status).toBe(404);
  const phone = devices.add("手机", "phone").token;
  expect((await as(phone, "/api/nodes/agent/hello", { protocol: 1 })).status).toBe(404);
  expect((await as("xw_fake", "/api/nodes/agent/hello", { protocol: 1 })).status).toBe(401);
  expect(b!.core.store.get("select 1 from inbox where who='owner'")).toBeUndefined();
  devices.remove(devices.all().find(one => one.name === "linux")!.id);
  door!.refresh();
  await until(() => !nodes!.ready("linux"));
  await far!.done.catch(() => undefined);
  expect((await look("read_file", { path: "~/说明.txt", machine: "linux" })).ok).toBe(false);
});

test("派活：点名 codex@linux 就在那台干，过程、命令、用量、结果都回来；看改动、接着改自己找得到是哪台", async () => {
  await join2(await setup());
  act("job_code", { project: "~/网站", task: "修一下", agent: "codex@linux" }, await b!.turn("owner", "@codex@linux 修一下网站"));
  await until(() => job().state === "done");
  expect(letters().at(-1)!.body).toContain("改好了");
  expect(existsSync(at("far/网站/fixed.txt"))).toBe(true);
  expect(used).toEqual(["linux/J1/700"]);
  expect(JSON.parse(b!.core.store.get("select text from journal where kind='command' order by id limit 1")!.text)).toMatchObject({ command: "跑测试", machine: "linux", job: "J1" });
  expect((await look("look_code", { job: "J1" })).text).toContain("不是 git 仓库"); // 问的是那台，它才知道有这个活
  act("job_code", { task: "再改改", continue: "J1" }, await b!.turn("owner", "接着改"));
  await until(() => b!.core.store.get("select 1 from jobs where id=2 and state='done'"));
  act("job_code", { task: "推上去", continue: "J1", then: "push" }, await b!.turn("other", "推一下"));
  const card = b!.core.gate.open().at(-1)!;
  expect(card.state).toBe("card"); // 别的电脑上的也一样
  expect(b!.core.gate.preview(card)).toContain("推送");
  expect(() => b!.core.jobs.start("code", "换一台", { byOwner: true }, { continue: "J1", machine: "本机" })).toThrow("linux");
});

test("干活时网断了，活不停，结果连回来再送；中枢重启也接得上，只送一次", async () => {
  const devices = await setup();
  await join2(devices, "echo THREAD t1; sleep 1; say 都做完了");
  act("job_code", { project: "~/网站", task: "慢活", machine: "linux" }, await b!.turn("owner", "派一个"));
  await until(() => job().state === "running" && String(job().progress).includes("Codex"));
  cut();
  await until(() => String(job().progress).includes("没连着"));
  await Bun.sleep(1200);
  expect(job().state).toBe("running");
  offline = false;
  await until(() => job().state === "done");
  expect(letters().filter(mail => mail.body.includes("都做完了")).length).toBe(1);

  // 中枢重启：换一个新的 Nodes 和 Core，用同一个库、同一个口。
  await until(() => nodesOnline());
  act("job_code", { project: "~/网站", task: "又一个慢活", machine: "linux" }, await b!.turn("owner", "再派一个"));
  await until(() => b!.core.store.get("select 1 from jobs where id=2 and progress like '%Codex%'"));
  await reopen(devices);
  await until(() => job(2).state === "done");
  expect(letters().filter(mail => mail.body.includes("又一个慢活")).length).toBe(1);
});

/** 中枢关掉再开：库还在，连着的那台自己找回来。 */
async function reopen(devices: Devices) {
  const port = Number(new URL(door!.url!).port);
  door!.close(); nodes!.close();
  const hands = await openHands({ dir: at("hub"), home: at("near"), now: () => Date.now(), rules: () => ({}), coders: () => [], isolate: () => Promise.resolve(false) });
  nodes = new Nodes({ dir: at("hub"), devices, hands, rules: () => ({}), used: () => undefined, changed: () => undefined });
  b!.swap({ packages: nodes.packages() });
  await b!.reboot();
  door = new Door({ core: b!.core, devices, nodes, port, agents: () => ({ agents: [] }), skew: () => 0, used: () => undefined, seen: () => undefined, press: { card: () => undefined, cancel: () => undefined, stop: () => Promise.resolve("") }, changed: () => undefined });
  door.refresh();
}

test("那台电脑重启了：对话还在就接着干完，接不上就说断了", async () => {
  const devices = await setup();
  await join2(devices, `echo THREAD t1; [ -n "$THREAD" ] && { say 接着做完了; exit 0; }; sleep 30`);
  act("job_code", { project: "~/网站", task: "长活", machine: "linux" }, await b!.turn("owner", "派一个"));
  await until(() => existsSync(at("node/code/J1.json")) && readFileSync(at("node/code/J1.json"), "utf8").includes("t1"));
  await far!.stop();
  await join2(devices, `[ -n "$THREAD" ] && say "接着做完了"`);
  await until(() => job().state === "done");
  expect(letters().at(-1)!.body).toContain("接着做完了");
});

test("叫停：连着就真停；没连着照实说，连回来马上停", async () => {
  const devices = await setup();
  await join2(devices, "echo THREAD t1; sleep 30; echo 不该有 > late.txt; say 完");
  act("job_code", { project: "~/网站", task: "一", machine: "linux" }, await b!.turn("owner", "派一个"));
  await until(() => String(job().progress).includes("开工"));
  expect(await b!.core.jobs.stop(1)).toContain("停了");
  await until(() => children.size === 0);
  act("job_code", { project: "~/网站", task: "二", machine: "linux" }, await b!.turn("owner", "再派一个"));
  await until(() => children.size === 1);
  cut();
  await until(() => !nodes!.ready("linux"));
  expect(await b!.core.jobs.stop(2)).toContain("没连着");
  expect(children.size).toBe(1);
  offline = false;
  await until(() => children.size === 0);
  expect(job(2).state).toBe("stopped");
});

test("在两台之间拿文件：放进玄武在那台的目录，原件不动；密钥拿不走", async () => {
  await join2(await setup());
  const big = Buffer.alloc(2_500_000, "玄武");
  writeFileSync(at("far/表格.bin"), big);
  const got = await look("carry_file", { path: "~/表格.bin", from: "linux", to: "本机" });
  expect(got.text).toContain(at("hub/work"));
  expect(readFileSync(at("hub/work/表格.bin")).equals(big)).toBe(true);
  expect((await look("carry_file", { path: "~/说明.txt", from: "本机", to: "linux" })).ok).toBe(true);
  expect(readFileSync(at("node/work/说明.txt"), "utf8")).toBe("玄武这台的");
  expect((await look("carry_file", { path: "~/网站/.env", from: "linux", to: "本机" })).ok).toBe(false);
  expect(existsSync(at("hub/work/.env"))).toBe(false);
});

test("眼前情况写得出有哪几台、连没连着、各自能做什么；@ 名单里也有", async () => {
  await join2(await setup());
  let view = viewText(b!.core, await b!.turn("owner", "在吗"));
  expect(view).toContain("linux");
  expect(view).toContain(at("far"));
  expect(view).toContain("codex");
  expect(nodes!.agents()).toEqual([{ id: "codex@linux", name: "Codex（linux）", problem: null }]);
  cut();
  await until(() => !nodes!.ready("linux"));
  view = viewText(b!.core, await b!.turn("owner", "现在呢"));
  expect(view).toMatch(/linux.*没连着/);
  expect(nodes!.agents()[0].problem).toContain("没连着");
});

test("codex@linux 和写明在 linux 上是一回事：授权、卡片都按实际那台算", async () => {
  const devices = await setup({ coders: () => [scripted("codex", FIX)] });
  mkdirSync(at("near/网站"));
  await join2(devices);
  // 授权写的是本机，AI 不限。
  b!.core.gate.draftGrant({ who: ["张三"], action: "job_code", args: { project: "~/网站", agent: "*", continue: "*", task: "*", machine: "本机" }, times: 5, period: "day", until: "2027-06-30", why: "张三提的小毛病直接修" }, await b!.turn("owner", "张三提的小毛病以后直接修"));
  b!.core.gate.approve(1);
  const turn = await b!.turn("other", "修一下");
  act("job_code", { project: "~/网站", task: "修", agent: "codex@linux" }, turn);
  expect(b!.state(2)).toBe("card");
  expect(b!.core.gate.preview(b!.core.gate.row(2))).toContain("linux");
  act("job_code", { project: "~/网站", task: "修", agent: "codex", machine: "本机" }, turn);
  await until(() => b!.state(3) === "done");
  await until(() => existsSync(at("near/网站/fixed.txt")));
  expect(existsSync(at("far/网站/fixed.txt"))).toBe(false);
});

test("那台做完了还没来得及送就重启：不重干，把做好的结果送回来", async () => {
  const devices = await setup();
  const once = "echo THREAD t1; echo 一次 >> count.txt; sleep 0.4; say 做好了";
  await join2(devices, once);
  act("job_code", { project: "~/网站", task: "活", machine: "linux" }, await b!.turn("owner", "派一个"));
  await until(() => existsSync(at("far/网站/count.txt")));
  cut();
  await until(() => readFileSync(at("node/code/J1.json"), "utf8").includes("做好了"));
  await far!.stop();
  offline = false;
  await join2(devices, once);
  await until(() => job().state === "done");
  expect(letters().at(-1)!.body).toContain("做好了");
  expect(readFileSync(at("far/网站/count.txt"), "utf8").trim().split("\n").length).toBe(1);
});

test("玄武换过库，编号从头数：不会拿那台的旧账当成这次做成了", async () => {
  const devices = await setup();
  await join2(devices);
  act("write_file", { path: "~/甲.txt", text: "x", machine: "linux" }, await b!.turn("owner", "写"));
  await until(() => b!.state(1) === "done");
  const old = JSON.parse(readFileSync(at("node/acts.json"), "utf8")) as Array<[string, string]>;
  expect(old.length).toBe(1);
  expect(old[0][0]).not.toBe("A1");
});

test("主人在那台电脑上自己开的会话，从这边问得到；两边不让看的项目都不给；断了就不在里面", async () => {
  const devices = await setup({ rules: () => ({ block: [at("far/私事")] }) });
  const id = "11111111-aaaa-4aaa-8aaa-111111111111", now = new Date().toISOString();
  for (const dir of ["far/.xuanwu/agent-hooks", "far/.claude/projects/-x", "far/私事"]) mkdirSync(at(dir), { recursive: true });
  writeFileSync(at(`far/.claude/projects/-x/${id}.jsonl`), [["user", "把按钮改成蓝色"], ["assistant", "改好了"]].map(([role, content]) => `${JSON.stringify({ type: role, timestamp: now, message: { role, content } })}\n`).join(""));
  const hook = (dir: string) => writeFileSync(at(`far/.xuanwu/agent-hooks/state-claude-${id}.json`), JSON.stringify({ session_id: id, cwd: at(dir), prompt_at: now, stop_at: now }));
  hook("far/网站"); expect(nodes!.sites().map(site => site.name)).toEqual(["本机"]);
  await join2(devices); await until(nodesOnline);
  const site = nodes!.sites().find(one => one.name === "linux")!;
  expect(await site.ask({ do: "list" })).toMatchObject([{ agent: "claude", id, project: "网站", title: "把按钮改成蓝色", said: "改好了" }]);
  expect(await site.ask({ do: "read", agent: "claude", id })).toMatchObject([{ user: "把按钮改成蓝色", assistant: "改好了" }]);
  const daily = () => site.ask({ do: "daily", bounds: [Date.parse(now), Date.parse(now) + 1000] });
  expect(await daily()).toEqual([{ start: Date.parse(now), id, agent: "claude", cwd: "~/网站", request: "把按钮改成蓝色", result: "改好了" }]);
  hook("far/私事"); expect(await daily()).toEqual([]);
  expect(await site.ask({ do: "list" })).toEqual([]);
  expect(await site.ask({ do: "read", agent: "claude", id })).toBeNull();
  await expect(site.ask({ do: "send", input: { agent: "claude", session_id: id, cwd: at("far/私事"), message_id: id, text: "偷看" } })).rejects.toThrow();
});
// —— 项目：名字换成哪台的哪个目录 ——
const repo = (path: string, remote: string) => { mkdirSync(path, { recursive: true }); for (const args of [["init", "-q", "-b", "main"], ["remote", "add", "origin", remote], ["-c", "user.name=a", "-c", "user.email=a@example.test", "commit", "-q", "--allow-empty", "-m", "开头"]]) Bun.spawnSync(["git", ...args], { cwd: path }); };
/** 主人在那台的这个目录里开过 Codex。 */
const worked = (home: string, cwd: string, id: string) => { const dir = join(home, ".xuanwu/agent-hooks"), when = new Date().toISOString(); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `state-codex-${id}.json`), JSON.stringify({ session_id: id, cwd, prompt_at: when, stop_at: when })); };
const MOKA = "git@github.com:me/moka.git";
async function two(script: string) {
  const devices = await setup({ projects: true, coders: () => [scripted("codex", script)] });
  repo(at("near/code/moka"), MOKA); worked(at("near"), at("near/code/moka"), "s-near");
  repo(at("far/work/moka"), MOKA); worked(at("far"), at("far/work/moka"), "s-far");
  await join2(devices, script);
  nodes!.survey();
  await until(() => book!.find("moka")?.places.length === 2);
}
const start = (args: Record<string, unknown>, kind = "code") => b!.core.jobs.start(kind, "登录页改一下", { byOwner: true }, args);
const over = async (id: number) => { await until(() => job(id).state !== "running"); return job(id); };

test("两台电脑各报各的仓库，同一个合成一个项目；拔掉那台的目录，过后自己去掉", async () => {
  await two("say 好了");
  expect(book!.find("moka")!.places.map(one => `${one.machine}:${one.path}`).sort()).toEqual(["linux:~/work/moka", "本机:~/code/moka"].sort());
  rmSync(at("far/work/moka"), { recursive: true });
  nodes!.survey(true);
  await until(() => book!.find("moka")?.places.length === 1);
});

test("派活写项目名就行：没定默认的退回来；定了就去那台那个目录，用定好的 AI 和模型，带上名片；点名哪台只管这一次", async () => {
  await two(`echo RUN 在干; say "$(pwd) $HOW $(echo "$TASK" | tr '\\n' ' ')"`);
  expect(b!.core.actions.get("job_code")!.refuse!({ project: "moka", task: "改" })).toContain("还没定");
  book!.set(book!.find("moka")!.id, { machine: "linux", agent: "codex", model: "gpt-x", effort: "high", notes: "别动 legacy 目录" });
  const args = b!.core.actions.get("job_code")!.tidy!({ project: "moka", task: "改" });
  expect(args).toMatchObject({ project: "~/work/moka", machine: "linux" });
  expect(args).not.toHaveProperty("model"); // 默认的开工时才取，不进授权要比的那几栏
  const preview = b!.core.actions.get("job_code")!.preview(args);
  for (const part of ["linux", "~/work/moka", "Codex", "gpt-x"]) expect(preview).toContain(part);
  const far = (await over(start({ project: "moka" }))).result;
  for (const part of [at("far/work/moka"), "gpt-x/high", "别动 legacy 目录"]) expect(far).toContain(part);
  const near = (await over(start({ project: "MOKA", machine: "本机" }))).result;
  expect(near).toContain(at("near/code/moka"));
  expect((await over(start({ project: "moka", agent: "codex@linux" }))).result).toContain(at("far/work/moka"));
  // 写目录的照旧，也认得是哪个项目。
  expect((await over(start({ project: "~/code/moka" }))).result).toContain("gpt-x/high");
  expect(() => start({ project: "没有这个" })).toThrow("没有叫");
});

test("默认的那台没开机：说清楚，不换到别的电脑", async () => {
  await two("say 好了");
  book!.set(book!.find("moka")!.id, { machine: "linux" });
  cut();
  await until(() => !nodes!.ready("linux"));
  expect(b!.core.actions.get("job_code")!.refuse!({ project: "moka", task: "改" })).toMatch(/linux 没连着.*issue/s);
  expect(() => start({ project: "moka" })).toThrow("没连着");
});

test("每台电脑各算各的：上限改了那台也认，远端并发的用量各归各的活", async () => {
  await two('sleep 1; case "$PWD" in */甲) echo USED 101;; */乙) echo USED 202;; esac; say 好了');
  for (const dir of ["甲", "乙", "丙"]) for (const home of ["near", "far"]) mkdirSync(at(home, dir));
  for (const dir of ["甲", "乙"]) start({ project: `~/${dir}` });
  expect(nodes!.room("本机")).toContain("两个");
  expect(nodes!.room("linux")).toBeUndefined();
  for (const dir of ["甲", "乙"]) start({ project: `~/${dir}`, machine: "linux" });
  expect(() => start({ project: "~/丙", machine: "linux" })).toThrow("两个");
  most.linux = 3;
  const id = start({ project: "~/丙", machine: "linux" });
  expect((await over(id)).state).toBe("done");
  await Promise.all([over(3), over(4)]);
  expect(used.sort()).toEqual(["linux/J3/101", "linux/J4/202"]);
});

test("那台上同一个项目正在改，当场说，不派过去再失败", async () => {
  await two("sleep 1; say 好了");
  start({ project: "moka", machine: "linux" });
  expect(() => start({ project: "~/work/moka", machine: "linux" })).toThrow("J1");
});

test("远端新开的 Codex 会话按 Issue 号命名，只向中枢要这次的名字", async () => {
  const devices = await setup();
  const got: unknown[] = [];
  await join2(devices, { id: "codex", name: "Codex", run({ issueId, title, step }) {
    const done = (async () => {
      got.push(issueId, typeof title === "function" ? await title(AbortSignal.timeout(3000)) : title);
      step({ said: "好了" });
    })();
    return { done, stop: async () => true };
  } });
  let asks = 0;
  b!.core.jobs.start("code", "正文里的 #11", { byOwner: true }, {
    machine: "linux", project: "~/网站", issueId: 134, issueTitle: async () => { asks++; return "#134｜修复｜消息重复"; },
  });
  await until(() => job().state === "done");
  expect([asks, ...got]).toEqual([1, 134, "#134｜修复｜消息重复"]);
  b!.core.jobs.start("code", "普通任务", { byOwner: true }, { machine: "linux", project: "~/网站", issueId: 134 });
  await until(() => job(2).state === "done");
  expect(got.slice(2)).toEqual([undefined, "玄武 J2：普通任务"]);
});

test("带图片的 Issue 本机与远端都拿到实际图片，远端交代单里没有本机路径", async () => {
  const runs: Array<Parameters<Coder["run"]>[0]> = [];
  const coder: Coder = { id: "codex", name: "Codex", run(input) {
    runs.push(input);
    input.step({ said: "看到了" });
    return { done: Promise.resolve(), stop: async () => true };
  } };
  const devices = await setup({ coders: () => [coder] });
  await join2(devices, coder);
  mkdirSync(at("near/网站"));
  const core = b!.core;
  const uploads = new Attachments(at("hub/uploads"), at("hub/work"), core.store);
  const pack = issuesPackage({ dir: at("hub/issues"), now: Date.now, attachments: () => uploads, own: () => undefined, home: machine => nodes!.homeOf(machine) });
  core.plug(pack);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const bytes = [png, Buffer.concat([png, Buffer.alloc(1_100_000)])];
  const ids = [];
  for (const data of bytes) ids.push((await uploads.add(new File([data], "image.png"))).id);
  for (const machine of ["本机", "linux"]) {
    await pack.page!.press({ act: "create", machine, project: "~/网站", goal: "对照截图", files: ids, agent: "codex@linux", queue: true });
    const run = await until(() => runs.find(one => one.cwd.endsWith(machine === "本机" ? "near/网站" : "far/网站")));
    expect(run.images).toHaveLength(2);
    for (const [i, path] of run.images!.entries()) {
      expect(path.startsWith(at(machine === "本机" ? "hub/work" : "node/work"))).toBe(true);
      expect(readFileSync(path).equals(bytes[i])).toBe(true);
      expect(run.prompt).toContain(path);
    }
    if (machine === "linux") expect(run.whole).not.toContain(at("hub"));
  }
  // 图片在建单后丢失，不能假装收到了继续做。
  await pack.page!.press({ act: "create", project: "~/网站", goal: "图片已丢失", files: ids });
  rmSync(at("hub/uploads", ids[0]), { recursive: true });
  await pack.page!.press({ act: "move", issues: [1], to: "done" });
  await pack.page!.press({ act: "move", issues: [3], to: "queued" });
  expect((pack.page!.view() as Board).issues.find(one => one.id === 3)).toMatchObject({ status: "needs_user" });
  expect(runs.length).toBe(2);
});

test("传图时断线或叫停，远端不会开工，重试不会误续不存在的会话", async () => {
  const devices = await setup();
  const runs: string[] = [];
  await join2(devices, { id: "codex", name: "Codex", run({ job, step }) {
    runs.push(job); step({ said: "好了" });
    return { done: Promise.resolve(), stop: async () => true };
  } });
  const path = at("hub/work/image.png");
  writeFileSync(path, Buffer.alloc(2_100_000, 8));
  const start = () => b!.core.jobs.start("code", "看图", { byOwner: true }, {
    machine: "linux", project: "~/网站", issueId: 12, issueTitle: async () => null, issueImages: () => [path],
  });
  start();
  cut();
  await until(() => job().state === "failed");
  expect(job().progress || "").toBe("");
  expect(job().result).toContain("未开工");
  offline = false;
  await until(() => nodes!.ready("linux"));
  start();
  await b!.core.jobs.stop(2);
  start();
  await until(() => job(3).state === "done");
  expect(runs).toEqual(["J3"]);
});

function remoteIssues() {
  const pack = issuesPackage({ dir: at("hub/issues"), now: Date.now, own: () => undefined, home: machine => nodes!.homeOf(machine) });
  b!.core.plug(pack); return pack;
}
test("远端默认用 Claude，额度用完只拦 Claude，试派接回同一台的原对话", async () => {
  const runs: Array<[number | undefined, string | undefined]> = [];
  const devices = await setup();
  await join2(devices, { id: "claude", name: "Claude", run({ issueId, thread, step }) {
    runs.push([issueId, thread]);
    step({ thread: "原对话", said: "测试里出现过 usage_limit_reached" });
    const done = runs.length === 1 ? Promise.reject(new Error("服务拒绝了请求\ninsufficient_quota")) : Promise.reject(new Error("fetch failed"));
    return { done, stop: async () => true };
  } });
  const pack = remoteIssues(), board = () => pack.page!.view() as Board;
  await pack.page!.press({ act: "create", machine: "linux", project: "~/网站", goal: "修复排序", queue: true });
  await until(() => job(1).state !== "running");
  expect(board().waits).toEqual([{ agent: "claude", name: "Claude" }]);
  await pack.page!.press({ act: "create", machine: "linux", project: "~/网站", goal: "改标题", queue: true });
  expect(board().issues.map(one => one.status)).toEqual(["queued", "queued"]);
  await pack.page!.press({ act: "retry", agent: "claude" });
  await until(() => job(2).state !== "running");
  expect(runs).toEqual([[1, undefined], [1, "原对话"]]);
  expect(board().issues.find(one => one.id === 1)?.note).toContain("没做成");
});
test("执行机自己查静默，连卡两次，隔着真实连接回到等你", async () => {
  let now = 0, check!: () => void, runs = 0;
  await join2(await setup(), { id: "codex", name: "Codex", run({ step }) {
    runs++; step({ thread: "原对话", said: "检查排序" }); return { done: new Promise<void>(() => {}), stop: async () => true };
  } }, { now: () => now, after(ms, fn) { if (ms === 900000) check = fn; return () => {}; } });
  const pack = remoteIssues(); await pack.page!.press({ act: "create", machine: "linux", project: "~/网站", goal: "修复排序", queue: true });
  for (const i of [1, 2]) { await until(() => runs === i); now += 900000; check(); }
  await until(() => job().state !== "running");
  expect((pack.page!.view() as Board).issues[0]).toMatchObject({ status: "needs_user", note: expect.stringContaining("检查排序") });
});
