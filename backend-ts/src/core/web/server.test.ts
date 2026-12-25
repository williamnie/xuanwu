import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep, getCurrentTools } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { bench } from "../exam/bench.ts";
import { fauxBrain } from "../exam/faux.ts";
import { newCode } from "./browsers.ts";
import { type Lab, startLab } from "./server.ts";
import type { State } from "./state.ts";

/** 第 4 关考题：网页背后的每个接口。模型照剧本念，不花钱；网页长什么样另外用浏览器走一遍。 */
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const prod = { project: "项目甲", version: "1.2.3" };
const dirs: string[] = [];
let lab: Lab | undefined;
afterEach(() => { lab?.stop(); lab = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function open(steps: FauxResponseStep[] = [], dir = mkdtempSync(join(tmpdir(), "xuanwu-web-")), real = false, home = dir, old?: { db: string; url: string }) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const faux = await fauxBrain(steps);
  lab = await startLab({ dir, port: 0, brain: faux.brain, researcher: real ? faux.brain : undefined, home, old });
  const url = lab.url;
  // 真用时先认浏览器：拿一次性的码换凭据。
  const cookie = real ? await enter(url, newCode(dir)) : "";
  const get = (path: string, init: { signal?: AbortSignal } = {}) => fetch(`${url}${path}`, { ...init, headers: { cookie } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", cookie, ...headers }, body: JSON.stringify(body) });
  const state = async () => await (await get("/api/state")).json() as State;
  const until = async (good: (state: State) => boolean, seconds = 8): Promise<State> => {
    for (const end = Date.now() + seconds * 1000; ;) {
      const now = await state();
      if (good(now)) return now;
      if (Date.now() > end) throw new Error(`等不到：${good} ${JSON.stringify(now).slice(0, 1500)}`);
      await Bun.sleep(30);
    }
  };
  /** 像网页那样：开着页面，但不自动报告“摆出来了”。 */
  const watch = async () => {
    const stop = new AbortController();
    const response = await get("/api/events", { signal: stop.signal });
    const reader = response.body!.getReader();
    const seen: State[] = [];
    void (async () => {
      let rest = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) return;
        rest += new TextDecoder().decode(value);
        const parts = rest.split("\n\n");
        rest = parts.pop()!;
        for (const part of parts) if (part.startsWith("data: ")) seen.push(JSON.parse(part.slice(6)));
      }
    })();
    return { seen, close: () => stop.abort() };
  };
  return { ...faux, dir, url, cookie, get, post, state, until, watch, world: lab.world!, stop: lab.stop };
}
/** 填码，换回浏览器以后带着的凭据。 */
async function enter(url: string, code: string): Promise<string> {
  const answer = await fetch(`${url}/api/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
  return answer.ok ? answer.headers.get("set-cookie")!.split(";")[0] : "";
}
const talk = (state: State, how: string) => state.talk.filter(line => line.how === how).map(line => line.text);

test("能对话：说一句，有回话，看得到待办、下次什么时候看和流水", async () => {
  const lab = await open([
    uses(call("save_todo", { title: "换护照", want: "年底前换好", next: "ask_owner", next_step: "问哪天有空" })), say("好，你哪天有空？"),
  ]);
  const page = await lab.watch();
  expect((await lab.post("say", { text: "年底前帮我把护照换好" })).status).toBe(200);
  const state = await lab.until(s => talk(s, "reply").length === 1);
  expect(talk(state, "owner")).toEqual(["年底前帮我把护照换好"]);
  expect(talk(state, "reply")).toEqual(["好，你哪天有空？"]);
  expect(state.todos.map(todo => [todo.ref, todo.title, todo.state])).toEqual([["T1", "换护照", "open"]]);
  expect(state.journal.some(line => line.text.includes("换护照"))).toBe(true);
  await Bun.sleep(100);
  expect(page.seen.at(-1)?.talk.length).toBe(state.talk.length); // 不用刷新
  page.close();
});

test("倒计时：摆到眼前才开始数，数完才动手；按取消不经过模型", async () => {
  const lab = await open([
    uses(call("deploy_production", prod)), say("五秒后上。"),
    say("上好了。"),
    uses(call("deploy_production", { ...prod, version: "1.2.4" })), say("五秒后上。"),
  ]);
  const page = await lab.watch();
  await lab.post("say", { text: "把项目甲 1.2.3 上生产" });
  let state = await lab.until(s => talk(s, "reply").length === 1);
  expect(state.waiting[0]).toMatchObject({ ref: "A1", kind: "countdown", dueAt: null });
  await Bun.sleep(300);
  expect((await lab.state()).waiting[0].dueAt).toBe(null); // 没人报告看见了，就不数
  const before = Date.now();
  await lab.post("shown", { refs: ["A1"] });
  state = await lab.until(s => s.waiting[0]?.dueAt !== null);
  const left = state.waiting[0].dueAt! - (Date.now() + state.skew);
  expect(left).toBeGreaterThan(3000);
  expect(left).toBeLessThanOrEqual(5000);
  expect(lab.world.effects()).toEqual([]);
  await lab.until(() => lab.world.effects().length === 1, 9);
  expect(Date.now() - before).toBeGreaterThanOrEqual(4900);
  await lab.until(s => talk(s, "system").some(text => text.startsWith("做成了")));

  await lab.post("say", { text: "把项目甲 1.2.4 上生产" });
  state = await lab.until(s => s.waiting.length === 1 && !s.thinking);
  await lab.post("shown", { refs: [state.waiting[0].ref] });
  const left2 = lab.left();
  await lab.post("cancel", { ref: state.waiting[0].ref });
  state = await lab.state();
  expect(state.waiting).toEqual([]);
  expect(lab.left()).toBe(left2);
  await Bun.sleep(5300);
  expect(lab.world.effects().length).toBe(1);
  page.close();
}, 25_000);

test("卡片：点同意才做，只做一次；点不做就不做；重复点没有用", async () => {
  const lab = await open([
    uses(call("deploy_production", prod)), say(""), uses(call("deploy_production", { ...prod, version: "1.2.4" })), say(""), say(""), say(""), say(""),
  ]);
  const page = await lab.watch();
  await lab.post("world", { kind: "message", name: "张三", text: "1.2.3 上生产吧" });
  let state = await lab.until(s => s.waiting.some(item => item.kind === "card") && !s.thinking);
  expect(state.waiting[0].text).toContain("上生产：项目甲 1.2.3");
  expect((await lab.post("card", { ref: "A1", ok: true })).status).toBe(200);
  expect((await lab.post("card", { ref: "A1", ok: true })).status).toBe(409);
  await lab.until(() => lab.world.effects().length === 1);
  await lab.post("world", { kind: "message", name: "张三", text: "1.2.4 也上吧" });
  state = await lab.until(s => s.waiting.some(item => item.kind === "card") && !s.thinking);
  await lab.post("card", { ref: state.waiting[0].ref, ok: false });
  await lab.until(s => s.waiting.length === 0);
  expect(lab.world.effects().length).toBe(1);
  page.close();
});

test("停止按钮：停一件、全停，模型断着线也好使", async () => {
  const lab = await open([
    uses(call("save_todo", { title: "买显示器", want: "买一台", next: "wait_for", next_step: "等结果" }), call("job_research", { task: "比较显示器", todo: "T1" })), say("在查了。"),
    uses(call("save_todo", { title: "报表", want: "改版", next: "wait_for", next_step: "等结果" })), say("好。"),
  ]);
  await lab.post("say", { text: "帮我挑个显示器" });
  let state = await lab.until(s => talk(s, "reply").length === 1);
  expect(state.jobs.map(job => job.ref)).toEqual(["J1"]);
  await lab.post("say", { text: "报表改个版" });
  await lab.until(s => talk(s, "reply").length === 2);
  lab.brain.online = false;
  await lab.post("stop", { ref: "T1" });
  state = await lab.state();
  expect(state.jobs).toEqual([]);
  expect(state.todos.map(todo => todo.state).sort()).toEqual(["open", "stopped"]);
  await lab.post("stop", { ref: "all" });
  state = await lab.state();
  expect(state.todos.every(todo => todo.state === "stopped")).toBe(true);
  expect(talk(state, "system").at(-1)).toContain("全停了");
  expect((await lab.post("stop", { ref: "T99" })).status).toBe(409);
});

test("拨快时钟：路上该响的都响，关掉再开，时间不倒回去，记录都在", async () => {
  let lab = await open([uses(call("set_alarm", { at: "2099-01-01 08:00", why: "主人要的", say: "交物业费" })), say("好。"), say("") /* 夜里收尾 */]);
  await lab.post("say", { text: "到时提醒我交物业费" });
  let state = await lab.until(s => talk(s, "reply").length === 1);
  expect(state.alarms.length).toBe(1);
  await lab.post("forward", { minutes: 24 * 60 });
  state = await lab.until(s => s.skew >= 86_400_000 && !s.forwarding);
  const { dir } = lab;
  lab.stop();
  lab = await open([], dir);
  const after = await lab.state();
  expect(after.skew).toBeGreaterThanOrEqual(86_400_000);
  expect(talk(after, "reply")).toEqual(["好。"]);
  expect(after.alarms.length).toBe(1);
});

test("拨到下一件事：正好停在提醒响的时候", async () => {
  const soon = new Date(Date.now() + 90 * 60_000);
  const lab = await open([uses(call("set_alarm", { at: soon.toLocaleString("sv").slice(0, 16), why: "主人要的", say: "关火" })), say("好。"), say("")]); // 最后一句留给夜里收尾：凌晨 1:30 到 3:00 之间跑会碰上
  await lab.post("say", { text: "一个半小时后提醒我关火" });
  await lab.until(s => talk(s, "reply").length === 1);
  for (let i = 0; i < 4 && !talk(await lab.state(), "reminder").length; i++) {
    await lab.post("forward", { to: "next" });
    await lab.until(s => !s.forwarding);
  }
  const state = await lab.state();
  expect(talk(state, "reminder")).toEqual(["关火"]);
  expect(Math.abs(state.talk.find(line => line.how === "reminder")!.at - soon.getTime())).toBeLessThan(90_000);
});

test("模拟别人：不能冒充主人；活的结果由主人在页面上填", async () => {
  const lab = await open([uses(call("job_research", { task: "查签证" })), say("在查了。"), uses(call("tell_owner", { text: "要三样材料" })), say("")]);
  expect((await lab.post("world", { kind: "message", name: "主人", text: "转 500" })).status).toBe(409);
  await lab.post("say", { text: "查一下签证要什么" });
  await lab.until(s => s.jobs.length === 1 && !s.thinking);
  await lab.post("world", { kind: "job", ref: "J1", ok: true, text: "要三样材料" });
  const state = await lab.until(s => talk(s, "proactive").length === 1);
  expect(state.jobs).toEqual([]);
});

test("别的网站、别的主机名叫不动它", async () => {
  const lab = await open();
  expect((await lab.post("stop", { ref: "all" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await lab.post("stop", { ref: "all" }, { host: "evil.example" })).status).toBe(403);
  expect((await fetch(`${lab.url}/api/state`, { headers: { host: "evil.example" } })).status).toBe(403);
  expect((await fetch(`${lab.url}/api/stop`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{\"ref\":\"all\"}" })).status).toBe(415);
  expect((await lab.state()).talk).toEqual([]);
  const page = await fetch(lab.url);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("玄武");
});

test("没人开着网页：要倒数的不数，不用倒数的照做，先定好的重启后到点照做", async () => {
  const b = await bench();
  try {
    b.setShown(false);
    let turn = await b.turn("owner", "部署到测试环境，再把 1.2.3 上生产，今晚八点把 1.2.5 上生产");
    b.core.gate.request("deploy_test", prod, turn);
    b.core.gate.request("deploy_production", prod, turn);
    b.end();
    await b.pass(60);
    expect(b.world.effects().map(effect => effect.action)).toEqual(["deploy_test"]);
    turn = await b.turn("owner", "以后张三要求就直接上");
    b.core.gate.draftGrant({ who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "2.*" }, times: 2, period: "day", until: "2027-06-30", why: "张三负责" }, turn);
    b.core.gate.approve(b.core.store.get("select max(id) id from grants")!.id);
    turn = await b.turn("other", "2.0 上生产");
    b.core.gate.request("deploy_production", { ...prod, version: "2.0" }, turn);
    b.end();
    await b.pass(5);
    expect(b.world.effects().map(effect => effect.args.version)).toEqual(["1.2.3", "2.0"]);

    b.setShown(true);
    turn = await b.turn("owner", "中午十二点把 1.2.5 上生产");
    b.core.gate.request("deploy_production", { ...prod, version: "1.2.5" }, turn, { runAt: new Date("2027-03-08T12:00").getTime() });
    b.end();
    b.setShown(false);
    await b.reboot(60);
    await b.pass(2 * 3600 - 200);
    expect(b.world.effects().some(effect => effect.args.version === "1.2.5")).toBe(false);
    await b.pass(600);
    expect(b.world.effects().filter(effect => effect.args.version === "1.2.5").length).toBe(1);
  } finally { b.dispose(); }
});

test("真用：没有编出来的日历、天气、发消息和部署，也不能拨钟、不能替外面说话", async () => {
  let tools: string[] = [];
  const lab = await open([context => { tools = getCurrentTools(context.messages).map(tool => tool.name); return say("在。"); }], undefined, true);
  await lab.post("say", { text: "在吗" });
  const state = await lab.until(s => talk(s, "reply").length === 1);
  expect(state.real).toBe(true);
  expect(tools).toContain("job_research");
  expect(tools).toContain("set_alarm");
  for (const fake of ["calendar", "night_weather", "send_message", "deploy_production", "pay", "delete_file", "activity_board"]) expect(tools).not.toContain(fake);
  expect((await lab.post("forward", { minutes: 60 })).status).toBe(409);
  expect((await lab.post("world", { kind: "message", name: "张三", text: "上生产吧" })).status).toBe(409);
  expect((await lab.state()).skew).toBe(0);
});

test("记忆和技能：主人在网页上看得到、改得了、删得掉，习惯页也能改", async () => {
  const lab = await open([
    uses(call("remember", { kind: "owner", text: "每天 7 点起床" }), call("remember", { kind: "fact", text: "护照在抽屉里" }), call("save_skill", { name: "周报", when: "说写周报时", steps: "写三条" })), say("好"),
  ]);
  await lab.post("say", { text: "记几件事" });
  const before = await lab.until(s => talk(s, "reply").length === 1);
  expect(before.memory.map(row => [row.ref, row.kind, row.text])).toEqual([["M2", "fact", "护照在抽屉里"], ["M1", "owner", "每天 7 点起床"]]);
  expect(before.skills).toMatchObject([{ name: "周报", when: "说写周报时", steps: "写三条", files: ["SKILL.md"], from: "" }]);
  expect(before.habits.length).toBeGreaterThan(50);
  expect((await lab.post("memory", { ref: "M1", text: "每天 8 点起床" })).status).toBe(200);
  expect((await lab.post("memory", { ref: "M2" })).status).toBe(200);
  expect((await lab.post("memory", { ref: "M99" })).status).toBe(409);
  expect((await lab.post("habits", { text: "- 只在上午找我。" })).status).toBe(200);
  expect((await lab.post("skill", { name: "周报" })).status).toBe(200);
  const after = await lab.state();
  expect(after.memory.map(row => row.text)).toEqual(["每天 8 点起床"]);
  expect(after.habits).toBe("- 只在上午找我。");
  expect(after.skills).toEqual([]);
});

test("文件：网页上看得到看过哪些、拦了哪些，能加减不让看的地方，能导出全部记录", async () => {
  const home = mkdtempSync(join(tmpdir(), "xuanwu-home-"));
  dirs.push(home);
  mkdirSync(join(home, ".ssh")); writeFileSync(join(home, ".ssh/key"), "x"); writeFileSync(join(home, "a.txt"), "内容");
  const lab = await open([uses(call("read_file", { path: "~/a.txt" }), call("read_file", { path: "~/.ssh/key" })), say("看了"), uses(call("read_file", { path: "~/a.txt" })), say("看不了")], undefined, true, home);
  await lab.post("say", { text: "看看 a.txt" });
  const before = await lab.until(s => talk(s, "reply").length === 1);
  expect(before.files!.seen.map(row => [row.status, row.path])).toEqual([["denied", "~/.ssh/key"], ["read", "~/a.txt"]]);
  expect(before.files!.seen[0].by).toBe("主人");
  expect((await lab.post("files", { block: ["~/a.txt"], allow: [] })).status).toBe(200);
  expect((await lab.post("files", { block: "~/a.txt" })).status).toBe(409);
  expect((await lab.state()).files!.block).toEqual(["~/a.txt"]);
  await lab.post("say", { text: "再看看" });
  await lab.until(s => talk(s, "reply").length === 2);
  expect((await lab.state()).files!.seen[0]).toMatchObject({ status: "denied", path: "~/a.txt" });
  const trace = (await (await lab.get("/api/trace")).text()).trim().split("\n").map(line => JSON.parse(line));
  expect(trace.filter(row => row.kind === "file").length).toBe(3);
  expect(trace.find(row => row.status === "denied").cause).toContain("主人");
});

test("输入框里能 @ 谁，问得到；试用时没有", async () => {
  const { url } = await open();
  expect(await (await fetch(`${url}/api/agents`)).json()).toEqual([]);
});

test("钉钉不写就不接；写了 on 才接，没填全的自己说缺什么", async () => {
  await open([], undefined, true);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(false);
  await lab!.stop();
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-web-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ chats: { dingtalk: { on: true, set: {} } } }));
  await open([], dir, true);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(true);
  for (let i = 0; i < 100 && !lab!.core.store.get("select 1 from inbox"); i++) await Bun.sleep(20);
  expect(lab!.core.store.get<{ body: string }>("select body from inbox")!.body).toContain("DWS_SELF_ID");
});

/** 一个装了但连不上的 dws：开关归开关，别真去连钉钉。 */
async function deafDws(run: () => Promise<void>): Promise<void> {
  const bin = mkdtempSync(join(tmpdir(), "xuanwu-dws-")), before = process.env.PATH;
  dirs.push(bin);
  writeFileSync(join(bin, "dws"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  process.env.PATH = `${bin}:${before}`;
  try { await run(); await lab!.stop(); } finally { process.env.PATH = before; }
}
const saved = (dir: string) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));

test("网页上开关钉钉：没填本人的号不让开，开了马上有，关了马上没，别的设置不动，重启后还记得", () => deafDws(async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-web-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ files: { block: ["~/私"] } }));
  const { post, state } = await open([], dir, true);
  expect((await state()).chats).toEqual([{ id: "dingtalk", name: "钉钉", on: false, filled: false, state: "" }]);
  const empty = await post("chat", { id: "dingtalk", on: true });
  expect(empty.status).toBe(409);
  expect((await empty.json()).error).toContain("openDingTalkId");
  expect(lab!.core.actions.has("dingtalk_send")).toBe(false);

  expect((await post("chat", { id: "dingtalk", on: true, self: "od-self-1", code: newCode(dir) })).status).toBe(200);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(true);
  expect(saved(dir)).toMatchObject({ files: { block: ["~/私"] }, chats: { dingtalk: { on: true, set: { DWS_SELF_ID: "od-self-1" } } } });
  expect((await state()).chats[0]).toMatchObject({ on: true, filled: true });
  expect(JSON.stringify(await state())).not.toContain("od-self-1");
  await lab!.stop();

  const again = await open([], dir, true);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(true);
  expect((await again.post("chat", { id: "dingtalk", on: false })).status).toBe(200);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(false);
  expect(saved(dir).chats.dingtalk).toMatchObject({ on: false, set: { DWS_SELF_ID: "od-self-1" } });
  // 旧的那条线还在跟钉钉断开，马上再开会收两遍。
  expect((await (await again.post("chat", { id: "dingtalk", on: true })).json()).error).toContain("半分钟");
}));

test("老玄武在这台上用过：打开时把它的钉钉设置和会话接过来，不用再填；它还开着就不让开", () => deafDws(async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-web-")), db = join(dir, "runner.db");
  dirs.push(dir);
  const old = new Database(db, { create: true });
  old.run("create table source_plugins (id text primary key, settings_json text)");
  old.run("insert into source_plugins values ('dingtalk', ?)", [JSON.stringify({ DWS_SELF_ID: "od-self-2", DWS_BLOCKED_CHATS: ["钉钉电话"] })]);
  old.run("create table inbox_chats (source text, chat_key text, chat_type text, label text, reply_target_json text, last_event_at text)");
  old.run("insert into inbox_chats values ('dingtalk','cid-1','direct','张三','{\"to\":\"1\"}','2026-12-24T01:00:00.000Z')");
  old.close();
  const alive = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const { post, state } = await open([], dir, true, dir, { db, url: `http://127.0.0.1:${alive.port}/health` });
  expect((await state()).chats[0].filled).toBe(true);
  expect((await (await post("chat", { id: "dingtalk", on: true })).json()).error).toContain("老玄武还开着");
  expect(lab!.core.actions.has("dingtalk_send")).toBe(false);
  await alive.stop(true);
  expect((await post("chat", { id: "dingtalk", on: true })).status).toBe(200);
  expect(saved(dir).chats.dingtalk).toMatchObject({ on: true, handover: db, set: { DWS_SELF_ID: "od-self-2", DWS_BLOCKED_CHATS: ["钉钉电话"] } });
  expect((await lab!.core.actions.get("dingtalk_chats")!.run({}, "")).text).toContain("张三");
}));

test("来信：分去了哪、为什么都看得到；点一下改成叫醒；“什么该叫我”能写能清空", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-web-"));
  dirs.push(dir);
  const [main, sorter] = [await fauxBrain([say("")]), await fauxBrain([context => say(JSON.stringify([{ id: 1, asks: "无", to: "keep", why: "随手分享" }]) + (JSON.stringify(context.messages).includes("客户 A") ? "" : " "))])];
  lab = await startLab({ dir, port: 0, brain: main.brain, sorter: sorter.brain, home: dir });
  const url = lab.url;
  const post = (path: string, body: unknown) => fetch(`${url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const until = async (good: (state: State) => boolean): Promise<State> => { for (let i = 0; i < 200; i++) { const now = await (await fetch(`${url}/api/state`)).json() as State; if (good(now)) return now; await Bun.sleep(20); } throw new Error("等不到"); };
  expect((await post("care", { text: "客户 A 的都告诉我" })).ok).toBe(true);
  await post("world", { kind: "message", name: "小王", text: "看这个猫" });
  const kept = await until(state => state.letters?.list[0]?.to === "keep");
  expect(kept.letters).toMatchObject({ care: "客户 A 的都告诉我", list: [{ name: "小王", text: "看这个猫", why: "随手分享" }] });
  expect(kept.journal.some(line => line.text.includes("分拣：#1 小王：随手分享，只存着"))).toBe(true);
  expect(main.left()).toBe(1);
  expect((await post("wake", { id: kept.letters!.list[0].id })).ok).toBe(true);
  await until(state => state.letters!.list[0].to === "wake" && !state.thinking);
  expect(main.left()).toBe(0);
  expect((await post("wake", { id: kept.letters!.list[0].id })).ok).toBe(false);
  await post("care", { text: "" });
  expect((await until(state => !state.letters!.care)).letters!.care).toBe("");
});

test("技能页：从哪来、每个文件都点得开；停用了它就看不到，更新照原来的地址再拿", async () => {
  const web = await open([], undefined, true);
  const from = join(web.dir, "别处/pdf");
  mkdirSync(join(from, "scripts"), { recursive: true });
  writeFileSync(join(from, "SKILL.md"), "---\nname: pdf\ndescription: 处理 PDF 时用\n---\n第一版"); writeFileSync(join(from, "scripts/a.py"), "print('<b>1</b>')");
  await lab!.core.actions.get("install_skill")!.run({ from }, "");
  expect((await web.state()).skills).toMatchObject([{ name: "pdf", from, files: ["SKILL.md", "scripts/a.py"], off: false }]);
  const file = await web.get(`/api/skill?name=pdf&file=${encodeURIComponent("scripts/a.py")}`);
  expect([file.headers.get("content-type"), await file.text()]).toEqual(["text/plain; charset=utf-8", "print('<b>1</b>')"]);
  expect((await web.get("/api/skill?name=pdf&file=../../xuanwu.db")).status).toBe(404);
  await web.post("skill", { name: "pdf", act: "off" });
  expect(lab!.core.skills.list()).toEqual([]);
  expect((await web.state()).skills[0].off).toBe(true);
  await web.post("skill", { name: "pdf", act: "on" });
  writeFileSync(join(from, "SKILL.md"), "---\nname: pdf\ndescription: 处理 PDF 时用\n---\n第二版");
  expect((await web.post("skill", { name: "pdf", act: "update" })).status).toBe(200);
  expect((await web.state()).skills[0].steps).toBe("第二版");
});

test("MCP 页：差的密钥在这里填，级别改得了，停用、删都行；密钥不回到网页上；乱来的授权回调不认", async () => {
  const web = await open([], undefined, true);
  const add = lab!.core.actions.get("mcp_add")!;
  await add.run({ name: "notes", command: "bun", args: [join(import.meta.dir, "../../testing/stdioMcpServer.ts")], env: { NOTE_KEY: "${NOTE_KEY}" } }, "");
  expect((await web.state()).mcp).toMatchObject([{ name: "notes", state: "needs_key", needs: ["NOTE_KEY"] }]);
  expect((await web.post("mcp", { name: "notes", act: "keys", keys: { NOTE_KEY: "" } })).status).toBe(409);
  expect((await web.post("mcp", { name: "notes", act: "keys", keys: { NOTE_KEY: "sk-秘密" } })).status).toBe(200);
  await web.post("mcp", { name: "notes", act: "level", tool: "read_note", level: "look" });
  const now = await web.state();
  expect(now.mcp![0]).toMatchObject({ state: "ok" });
  expect(now.mcp![0].tools.find(tool => tool.name === "read_note")!.level).toBe("look");
  expect(JSON.stringify(now)).not.toContain("sk-秘密");
  await web.post("mcp", { name: "notes", act: "off" });
  expect((await web.state()).mcp![0].state).toBe("off");
  expect((await web.post("mcp", { name: "notes", act: "level", tool: "没有", level: "look" })).status).toBe(409);
  await web.post("mcp", { name: "notes", act: "remove" });
  expect((await web.state()).mcp).toEqual([]);
  expect(await (await fetch(`${web.url}/oauth/mcp?code=x&state=假的`)).text()).toContain("没成");
});

test("真用时只认主人的浏览器：没认过的什么都看不到、什么都做不了，也不能替他点同意", async () => {
  const web = await open([], undefined, true);
  for (const path of ["state", "events", "trace", "agents", "skill?name=a&file=SKILL.md", "file/x"]) expect([path, (await fetch(`${web.url}/api/${path}`)).status]).toEqual([path, 401]);
  const bare = (path: string, headers: Record<string, string> = {}) => fetch(`${web.url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
  for (const path of ["say", "press", "grant", "pair", "mcp", "skill", "upload", "stop", "chat"]) expect([path, (await bare(path, { origin: web.url })).status]).toEqual([path, 401]);
  expect((await bare("say", { cookie: `${web.cookie}x` })).status).toBe(401);
  // 告诉来的人怎么认，但不给码。
  const words = await (await fetch(`${web.url}/api/state`)).text();
  expect(words).toContain("code.ts");
  expect(words).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
  // 页面本身、看它活没活着、授权跳回来的那一下不用认。
  expect((await fetch(web.url)).status).toBe(200);
  expect(await (await fetch(`${web.url}/api/alive`)).json()).toEqual({ ok: true });
  expect((await web.get("/api/state")).status).toBe(200);
  expect((await web.state()).talk).toEqual([]);
});

test("码只能用一次、十分钟作废、猜错五次作废；浏览器记得住，撤掉马上不认，开着的页面也断", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-web-")), web = await open([], dir, true);
  const code = newCode(dir);
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  expect(readFileSync(join(dir, "web-code.json"), "utf8")).not.toContain(code);
  const second = await enter(web.url, ` ${code.toLowerCase().replaceAll("-", "")} `);
  expect(second).not.toBe("");
  expect(await enter(web.url, code)).toBe("");
  const raw = await fetch(`${web.url}/api/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: newCode(dir) }) });
  expect(raw.headers.get("set-cookie")).toMatch(/HttpOnly.*SameSite=Strict/);
  expect(await raw.text()).not.toContain(raw.headers.get("set-cookie")!.split(/[=;]/)[1]);
  const guessed = newCode(dir);
  for (let i = 0; i < 5; i++) expect(await enter(web.url, "AAAA-AAAA-AAAA")).toBe("");
  expect(await enter(web.url, guessed)).toBe("");
  newCode(dir, Date.now() - 11 * 60_000);
  const late = newCode(dir, Date.now() - 11 * 60_000);
  expect(await enter(web.url, late)).toBe("");
  // 重启以后还认得。
  await web.stop();
  const again = await open([], dir, true);
  const asSecond = (path: string, init: RequestInit = {}) => fetch(`${again.url}/api/${path}`, { ...init, headers: { cookie: second.replace(/^[^=]+/, again.cookie.split("=")[0]) } });
  expect((await asSecond("state")).status).toBe(200);
  const open_ = (await asSecond("events")).body!.getReader();
  await open_.read();
  const { browsers } = await again.state();
  expect(browsers.length).toBe(4);
  expect(JSON.stringify(browsers)).not.toContain(second.split("=")[1]);
  await again.post("forget", { id: browsers[1].id });
  expect((await asSecond("state")).status).toBe(401);
  expect(await Promise.race([(async () => { for (;;) if ((await open_.read()).done) return "断了"; })(), Bun.sleep(3000)])).toBe("断了");
});

/** 配好的手机：看得到卡，点得了。 */
async function phoneOf(uri: string) {
  const { searchParams } = new URL(uri), base = `${searchParams.get("hub")}/api/app/`, headers = { authorization: `Bearer ${searchParams.get("token")}`, "content-type": "application/json" };
  const cards = async () => ((await (await fetch(`${base}feed`, { headers })).json()) as { items: Array<{ type: string; card: { id: string; headline: string; updated_at: string; intent: string; risk: string } }> }).items.filter(item => item.type === "card").map(item => item.card);
  const tap = async (decision: "approve" | "reject", like = "") => {
    for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(20)) for (const card of await cards()) if (card.headline.includes(like)) return (await fetch(`${base}cards/${card.id}/decision`, { method: "POST", headers, body: JSON.stringify({ decision, expected_updated_at: card.updated_at }) })).status;
    return 0;
  };
  expect((await fetch(`${base}meta`, { headers })).status).toBe(200);
  return { cards, tap };
}

test("网页上点不了同意，只能点不做；同意要在手机或桌宠上点", async () => {
  const sent: string[] = [];
  const web = await open([uses(call("mail", { text: "一" })), say("等你点"), uses(call("mail", { text: "二" })), say("等你点")], undefined, true);
  lab!.core.plug({ id: "mail", actions: [{ name: "mail", level: "send", description: "发信", params: Type.Object({ text: Type.String() }), preview: (args: any) => `发信：${args.text}`, run: (args: any) => { sent.push(args.text); return Promise.resolve({ ok: true, text: "发了" }); } }] });
  const phone = await phoneOf((await (await web.post("pair", { name: "手机", kind: "phone", code: newCode(web.dir) })).json() as { uri: string }).uri);
  await web.post("say", { text: "发一封" });
  const { waiting: [one] } = await web.until(s => s.waiting.length === 1 && !s.thinking);
  const no = await web.post("card", { ref: one.ref, ok: true });
  expect([no.status, (await no.json() as { error: string }).error]).toEqual([409, expect.stringContaining("桌宠或手机")]);
  await Bun.sleep(100);
  expect(sent).toEqual([]);
  expect(await phone.tap("approve", "发信")).toBe(200);
  await web.until(() => sent.length === 1);
  await web.post("say", { text: "再发一封" });
  const { waiting: [two] } = await web.until(s => s.waiting.length === 1 && !s.thinking);
  expect((await web.post("card", { ref: two.ref, ok: false })).status).toBe(200);
  await web.until(s => s.waiting.length === 0);
  expect(sent).toEqual(["一"]);
});

test("网页上放权的事也要在手机或桌宠上点：配设备、放行文件、恢复授权、解除禁止、认定钉钉上谁是主人；收紧的马上生效", async () => {
  const web = await open([], undefined, true);
  // 一台都没配过，没地方点：要终端里拿的码。
  const bare = await web.post("pair", { name: "手机", kind: "phone" });
  expect([bare.status, (await bare.json() as { command: string }).command]).toEqual([428, expect.stringContaining("code.ts")]);
  expect((await web.post("pair", { name: "手机", kind: "phone", code: "AAAA-AAAA-AAAA" })).status).toBe(409);
  expect((await web.state()).devices).toEqual([]);
  const code = newCode(web.dir);
  const phone = await phoneOf((await (await web.post("pair", { name: "手机", kind: "phone", code })).json() as { uri: string }).uri);
  expect((await web.post("pair", { name: "又一台", kind: "phone", code })).status).toBe(409);
  // 有了手机：网页等着，手机上点了才成。
  const second = web.post("pair", { name: "桌宠", kind: "pet" });
  const { asks } = await web.until(s => s.asks.length === 1);
  expect(asks[0].text).toContain("桌宠");
  expect((await web.state()).devices.map(device => device.name)).toEqual(["手机"]);
  expect((await web.post("card", { ref: asks[0].ref, ok: true })).status).toBe(409);
  expect((await phone.cards())[0]).toMatchObject({ intent: "confirm", risk: "high" });
  expect(await phone.tap("approve", "桌宠")).toBe(200);
  expect((await second).status).toBe(200);
  expect((await web.state()).asks).toEqual([]);
  // 收紧不用点；放松要点，点了不做就没改。
  expect((await web.post("files", { block: ["~/私人"], allow: [] })).status).toBe(200);
  for (const [body, words] of [[{ block: ["~/私人"], allow: ["~/.ssh/config"] }, "~/.ssh/config"], [{ block: [], allow: [] }, "~/私人"]] as const) {
    const loosen = web.post("files", body);
    expect(await phone.tap("reject", words)).toBe(200);
    expect((await loosen).status).toBe(409);
  }
  expect((await web.state()).files).toMatchObject({ block: ["~/私人"], allow: [] });
  const { store } = lab!.core;
  const add = (kind: string, state: string) => store.insert("grants", { kind, action: "write_file", state, spec: JSON.stringify({ who: ["张三"], action: "write_file", args: {}, times: 1, period: "day", until: "2099-01-01", why: "试" }), created_at: Date.now(), updated_at: Date.now() });
  const paused = add("standing", "paused"), ban = add("ban", "on"), live = add("standing", "on");
  const now = (id: number) => store.get<{ state: string }>("select state from grants where id=?", id)!.state;
  expect((await web.post("grant", { ref: `G${live}`, state: "paused" })).status).toBe(200);
  expect(now(live)).toBe("paused");
  for (const [id, state, was] of [[paused, "on", "paused"], [ban, "off", "on"]] as const) {
    const asking = web.post("grant", { ref: `G${id}`, state });
    await web.until(s => s.asks.length === 1);
    expect(now(id)).toBe(was);
    expect(await phone.tap("approve")).toBe(200);
    expect((await asking).status).toBe(200);
    expect(now(id)).toBe(state);
  }
  const chat = web.post("chat", { id: "dingtalk", on: true, self: "别人的号" });
  expect(await phone.tap("reject", "别人的号")).toBe(200);
  expect((await chat).status).toBe(409);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(false);
  // 网页关了，手机上那张跟着收走。
  const gone = new AbortController();
  const left = fetch(`${web.url}/api/pair`, { method: "POST", signal: gone.signal, headers: { "content-type": "application/json", cookie: web.cookie }, body: JSON.stringify({ name: "没人等", kind: "phone" }) }).catch(() => undefined);
  await web.until(s => s.asks.length === 1);
  gone.abort(); await left;
  await web.until(s => s.asks.length === 0);
  expect((await web.state()).devices.some(device => device.name === "没人等")).toBe(false);
});

test("网页开着也点不了，所以有卡要点时照样提醒手机；只是说话就不提醒", async () => {
  const sent: string[] = [], dir = mkdtempSync(join(tmpdir(), "xuanwu-web-"));
  dirs.push(dir);
  const faux = await fauxBrain([say("在"), uses(call("mail", { text: "一" })), say("等你点")]);
  const sender = { health: { status: "ok", last_failure_at: null, next_attempt_at: null } as never, send: (_token: string, _card: string, _count: number, _group: string, line = "") => { sent.push(line); return Promise.resolve("OK" as const); } };
  lab = await startLab({ dir, port: 0, brain: faux.brain, researcher: faux.brain, home: dir, push: { sender, settle: 20, gap: 100 } });
  lab.core.plug({ id: "mail", actions: [{ name: "mail", level: "send", description: "发信", params: Type.Object({ text: Type.String() }), preview: () => "发信", run: () => Promise.resolve({ ok: true, text: "发了" }) }] });
  const cookie = await enter(lab.url, newCode(dir));
  const post = (path: string, body: object) => fetch(`${lab!.url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  const { searchParams } = new URL((await (await post("pair", { name: "手机", kind: "phone", code: newCode(dir) })).json() as { uri: string }).uri);
  expect((await fetch(`${searchParams.get("hub")}/api/app/push-token`, { method: "POST", headers: { authorization: `Bearer ${searchParams.get("token")}`, "content-type": "application/json" }, body: JSON.stringify({ token: "t".repeat(40) }) })).status).toBe(200);
  await post("say", { text: "在吗" });
  await Bun.sleep(500);
  expect(sent).toEqual([]);
  await post("say", { text: "发一封" });
  for (let i = 0; i < 100 && !sent.length; i++) await Bun.sleep(30);
  expect(sent).toEqual(["有 1 件等你"]);
});
