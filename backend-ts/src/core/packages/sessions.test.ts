import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bench, bench } from "../exam/bench.ts";
import { viewText } from "../view.ts";
import type { FileRules } from "./files.ts";
import { openSessions, sessionsPackage } from "./sessions.ts";

/** 考题：主人自己在 Codex、Claude 里干的活，玄武看得到，但一个字都不改。靠的是已经装好的 hook 留下的记录和它们自己存的对话。 */
const root = mkdtempSync(join(tmpdir(), "xuanwu-sessions-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let now: Bench | undefined;
afterEach(() => { now?.dispose(); now = undefined; });

const CLAUDE = "11111111-aaaa-4aaa-8aaa-111111111111", CODEX = "01a2a1c7-87c5-7e23-b056-43fb3a0ced27";
let count = 0;
async function owner(rules: () => FileRules = () => ({})) {
  const home = join(root, `home${++count}`);
  for (const dir of [".xuanwu/agent-hooks", ".claude/projects/-x", ".codex/sessions/2026/12/22"]) mkdirSync(join(home, dir), { recursive: true });
  const pack = sessionsPackage({ home, rules, now: () => now!.core.clock.now() });
  now = await bench({ packages: [pack] });
  const { core } = now;
  const at = (minutes: number) => new Date(core.clock.now() - minutes * 60_000).toISOString();
  const claude = join(home, `.claude/projects/-x/${CLAUDE}.jsonl`), codex = join(home, `.codex/sessions/2026/12/22/rollout-2026-12-22T23-22-19-${CODEX}.jsonl`);
  const lines = (file: string, rows: unknown[], minutes: number) => { writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join("")); const when = new Date(at(minutes)); utimesSync(file, when, when); };
  const state = (agent: string, id: string, cwd: string, prompt: number, stop?: number) => writeFileSync(join(home, `.xuanwu/agent-hooks/state-${agent}-${id}.json`), JSON.stringify({ session_id: id, cwd, prompt_at: at(prompt), ...(stop === undefined ? {} : { stop_at: at(stop) }) }));
  lines(claude, [
    { type: "user", isMeta: true, timestamp: at(61), message: { role: "user", content: "程序塞的" } },
    { type: "user", timestamp: at(60), message: { role: "user", content: "把登录页的按钮改成蓝色" } },
    { type: "assistant", timestamp: at(59), message: { role: "assistant", content: [{ type: "thinking", thinking: "想" }, { type: "tool_use", name: "Bash", input: {} }] } },
    { type: "user", timestamp: at(58), message: { role: "user", content: [{ type: "tool_result", content: "一大堆输出" }] } },
    { type: "assistant", timestamp: at(50), message: { role: "assistant", content: [{ type: "text", text: "改好了，按钮现在是蓝色" }] } },
    { type: "ai-title", aiTitle: "登录页按钮改色" },
  ], 50);
  lines(codex, [
    { type: "session_meta", timestamp: at(9), payload: { id: CODEX } },
    { type: "response_item", timestamp: at(9), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>程序塞的</environment_context>" }] } },
    { type: "response_item", timestamp: at(8), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "查一下为什么部署失败" }] } },
  ], 1);
  state("claude", CLAUDE, join(home, "网站"), 60, 50);
  state("codex", CODEX, join(home, "后台"), 8);
  const look = async (args: Record<string, unknown> = {}) => (await core.actions.get("look_sessions")!.run(args, "", undefined, core.journal.log({}))).text;
  return { home, core, look, claude, codex, state, pack };
}

test("眼前就看得到主人最近在哪几个会话里干活：哪个 AI、哪个项目、在说什么、还在不在跑", async () => {
  const { core } = await owner();
  const lines = viewText(core, await now!.turn("owner", "在吗", {})).split("\n");
  const from = lines.findIndex(line => line.startsWith("主人自己的 AI 会话"));
  const [first, second] = lines.slice(from + 1, from + 3);
  for (const part of ["Codex", "~/后台", "正在干活", "查一下为什么部署失败"]) expect(first).toContain(part);
  for (const part of ["Claude", "~/网站", "停着", "登录页按钮改色"]) expect(second).toContain(part);
});

test("翻一个会话：主人说了什么、它最后怎么答的；程序塞的话、命令输出、它怎么想的不带", async () => {
  const { look } = await owner();
  const all = await look();
  expect(all).toContain(CLAUDE.slice(0, 8));
  const one = await look({ session: CLAUDE.slice(0, 8) });
  for (const part of ["把登录页的按钮改成蓝色", "改好了，按钮现在是蓝色", "不是对你说的"]) expect(one).toContain(part);
  for (const part of ["程序塞的", "一大堆输出", "想"]) expect(one.replace("不是对你说的", "")).not.toContain(part);
  expect(await look({ project: "后台" })).not.toContain("网站");
  expect(await look({ session: "没有这个" })).toContain("没有");
});

test("不知道是哪个会话：拿话去搜，主人说过的全文都比，列出几个和对得上的那句；程序塞的、AI 说的不算主人说的", async () => {
  const { look, claude, home, state } = await owner();
  const say = (text: string) => appendFileSync(claude, `${JSON.stringify({ type: "user", timestamp: new Date(now!.core.clock.now() - 55 * 60_000).toISOString(), message: { role: "user", content: text } })}\n`);
  say("退款回调要验签，密钥 token=abcdef123456 放环境变量");
  const got = await look({ query: "退款的回调验签怎么弄的" });
  expect(got).toContain(CLAUDE.slice(0, 13));
  expect(got).toContain("退款回调要验签");
  expect(got).not.toContain("abcdef123456");
  expect(got).not.toContain(CODEX.slice(0, 13));
  expect(got).toContain("不一定");
  // 标题里没有、后来才说的，也搜得到；文件变长了要重新读。
  say("顺便把 webhook 重试次数改成五次");
  expect(await look({ query: "webhook 重试" })).toContain("webhook 重试次数改成五次");
  expect(await look({ query: "部署为什么失败" })).toContain(CODEX.slice(0, 13));
  expect(await look({ query: "程序塞的东西" })).not.toContain("程序塞的");
  expect(await look({ query: "量子物理" })).toContain("没有");
  expect(await look({ query: "webhook 重试", project: "后台" })).toContain("没有");
  state("claude", CLAUDE, join(home, "网站"), 60, 50);
});

test("不让看的项目，搜也搜不到", async () => {
  const { look } = await owner(() => ({ block: ["~/网站"] }));
  expect(await look({ query: "登录页的按钮改成蓝色" })).not.toContain("登录页");
});

test("Codex 压缩过的旧对话也读得出来", async () => {
  const { look, codex } = await owner();
  const text = await Bun.file(codex).text();
  writeFileSync(`${codex}.zst`, Bun.zstdCompressSync(text));
  rmSync(codex);
  expect(await look({ session: CODEX })).toContain("查一下为什么部署失败");
});

test("看过哪个会话，流水里有；主人不让看的项目，那里的会话也不给看", async () => {
  const open = await owner();
  await open.look({ session: CLAUDE });
  expect(open.core.store.all("select text from journal where kind='file'").some(row => String(row.text).includes(CLAUDE))).toBe(true);
  now!.dispose();
  const shut = await owner(() => ({ block: ["~/网站"] }));
  expect(await shut.look()).not.toContain("登录页");
  expect(await shut.look({ session: CLAUDE })).not.toContain("蓝色");
  expect(viewText(shut.core, await now!.turn("owner", "在吗", {}))).not.toContain("登录页");
});

test("记录坏了一行、对话找不到，别的照样列；没装过 hook 就没有这一段", async () => {
  const { look, claude, home, core } = await owner();
  appendFileSync(claude, "{坏的\n");
  writeFileSync(join(home, ".xuanwu/agent-hooks/state-codex-坏的.json"), "{");
  rmSync(join(home, ".codex"), { recursive: true });
  const all = await look();
  for (const part of ["登录页按钮改色", "~/后台"]) expect(all).toContain(part);
  rmSync(join(home, ".xuanwu"), { recursive: true });
  expect(viewText(core, await now!.turn("owner", "在吗", {}))).not.toContain("主人自己的 AI 会话");
});

test("主人现在正在哪几个目录里干活：停着的、早就没动静的、不让看的都不算", async () => {
  let block: string[] = [];
  const { pack, home, state } = await owner(() => ({ block }));
  expect(pack.working()).toEqual([{ id: CODEX, who: "Codex", cwd: join(home, "后台"), title: "查一下为什么部署失败" }]);
  state("codex", CODEX, join(home, "后台"), 8, 1);
  expect(pack.working()).toEqual([]);
  state("codex", CODEX, join(home, "后台"), 8);
  block = ["~/后台"];
  expect(pack.working()).toEqual([]);
});

test("Codex 答完一轮会自己另起一个不留对话文件的会话，只有开工没有停下：不算主人在干活，也不挤进眼前", async () => {
  const { core, pack, home, state, look } = await owner();
  state("codex", CODEX, join(home, "后台"), 8, 1);
  for (let i = 0; i < 7; i++) state("codex", `01a2a1c7-0000-7e23-b056-00000000000${i}`, join(home, "后台"), 0.5);
  expect(pack.working()).toEqual([]);
  const seen = viewText(core, await now!.turn("owner", "在吗", {}));
  expect(seen).toContain("查一下为什么部署失败");
  expect(seen).toContain("登录页按钮改色");
  for (const text of [seen, await look()]) expect(text).not.toContain("正在干活");
  // 同一个目录里真有一个在干的，照样认得出。
  state("codex", CODEX, join(home, "后台"), 0.4, 1);
  expect(pack.working().map(one => one.id)).toEqual([CODEX]);
});

test("主人按 Esc 打断、直接关掉的，不算还在干活；再说一句就又算；只是聊到打断这句话的不算打断", async () => {
  const { pack, home, state, look, claude, codex, core } = await owner();
  const at = (minutes: number) => new Date(core.clock.now() - minutes * 60_000).toISOString();
  const busy = () => pack.working().map(one => one.id).sort();
  const event = (type: string, minutes: number) => appendFileSync(codex, `${JSON.stringify({ type: "event_msg", timestamp: at(minutes), payload: { type } })}\n`);
  const row = (type: string, content: unknown, minutes: number) => appendFileSync(claude, `${JSON.stringify({ type, timestamp: at(minutes), message: { role: type, content } })}\n`);
  state("claude", CLAUDE, join(home, "网站"), 6);
  event("task_started", 8);
  expect(busy()).toEqual([CODEX, CLAUDE].sort());

  event("turn_aborted", 5);
  expect(busy()).toEqual([CLAUDE]);
  expect(await look({ project: "后台" })).toContain("打断");
  // 刚说了下一句，对话文件里还没写到，也要算忙。
  state("codex", CODEX, join(home, "后台"), 4);
  expect(busy()).toEqual([CODEX, CLAUDE].sort());
  event("task_started", 4);
  expect(busy()).toEqual([CODEX, CLAUDE].sort());
  event("turn_aborted", 3);

  row("user", [{ type: "tool_result", content: "代码里写着 [Request interrupted by user]" }], 5);
  row("assistant", [{ type: "text", text: "[Request interrupted by user] 是打断的记号" }], 5);
  expect(busy()).toEqual([CLAUDE]);
  row("user", [{ type: "text", text: "[Request interrupted by user for tool use]" }], 4);
  appendFileSync(claude, `${JSON.stringify({ type: "last-prompt" })}\n`);
  expect(busy()).toEqual([]);
  row("user", "接着改", 2);
  state("claude", CLAUDE, join(home, "网站"), 2);
  expect(busy()).toEqual([CLAUDE]);

  // 没等它停下就关了窗口。
  writeFileSync(join(home, `.xuanwu/agent-hooks/state-claude-${CLAUDE}.json`), JSON.stringify({ session_id: CLAUDE, cwd: join(home, "网站"), prompt_at: at(2), end_at: at(1) }));
  expect(busy()).toEqual([]);
});

test("hook 原地等长改写、文件时间没变，也能认出 Codex 再开工和再次停下", async () => {
  const { home, pack, state } = await owner();
  const file = join(home, `.xuanwu/agent-hooks/state-codex-${CODEX}.json`), when = new Date();
  const working = (prompt: number, stop: number) => {
    state("codex", CODEX, join(home, "后台"), prompt, stop);
    utimesSync(file, when, when);
    return pack.working().map(one => one.id);
  };
  expect(working(8, 5)).toEqual([]);
  expect(working(4, 5)).toEqual([CODEX]);
  expect(working(4, 1)).toEqual([]);
});

test("会话再多也不把目录翻来翻去：按编号里的日期直接找；没有对话文件的，也不会每次都把全部翻一遍", async () => {
  const { home, pack, core } = await owner();
  const id = (i: number) => { const t = (core.clock.now() - (i + 1) * 60_000).toString(16).padStart(12, "0"); return `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${String(i).padStart(12, "0")}`; };
  const put = (i: number, file: boolean) => {
    const at = new Date(core.clock.now() - (i + 1) * 60_000), day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(n => String(n).padStart(2, "0"));
    const dir = join(home, ".codex/sessions", ...day);
    mkdirSync(dir, { recursive: true });
    if (file) writeFileSync(join(dir, `rollout-x-${id(i)}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: {} })}\n`);
    writeFileSync(join(home, `.xuanwu/agent-hooks/state-codex-${id(i)}.json`), JSON.stringify({ session_id: id(i), cwd: join(home, `活${i}`), prompt_at: at.toISOString(), stop_at: at.toISOString() }));
  };
  for (let i = 0; i < 40; i++) put(i, i % 2 === 0);
  writeFileSync(join(home, ".xuanwu/agent-hooks/state-codex-old-style.json"), JSON.stringify({ session_id: "old-style", cwd: home, prompt_at: new Date(core.clock.now()).toISOString() }));
  const all = spyOn(Bun.Glob.prototype, "scanSync");
  try {
    for (let i = 0; i < 5; i++) expect(pack.worked(7).length).toBe(43);
    expect(all.mock.calls.length).toBeLessThan(2);
  } finally { all.mockRestore(); }
  expect((await core.actions.get("look_sessions")!.run({ session: id(2) }, "", undefined, core.journal.log({}))).text).not.toContain("找不到");
});

test("别的 AI 在用的长对话，多写一行只看新的那行，不把整个文件重读一遍；主人后来插了话，照样认得出", async () => {
  const { home, codex } = await owner();
  const row = (role: string, text: string, i = 0) => `${JSON.stringify({ type: "response_item", timestamp: new Date(i).toISOString(), payload: { type: "message", role, content: [{ type: "input_text", text }] } })}\n`;
  writeFileSync(codex, `${JSON.stringify({ type: "session_meta", payload: { id: CODEX } })}\n${row("user", "[ocs wake] 别的 AI 叫它的")}${Array.from({ length: 8000 }, (_, i) => row("assistant", `第 ${i} 步${"啊".repeat(60)}`, i)).join("")}`);
  const sessions = openSessions({ home, rules: () => ({}), now: () => now!.core.clock.now() }), one = () => sessions.recent(7).find(row => row.id === CODEX)!;
  const parsed = (work: () => void) => { const spy = spyOn(JSON, "parse"); try { work(); return spy.mock.calls.length; } finally { spy.mockRestore(); } };
  let session = one();
  expect(parsed(() => { expect(sessions.byOwner(session)).toBe(false); })).toBeLessThan(2500);
  appendFileSync(codex, row("assistant", "又一步"));
  session = one();
  expect(parsed(() => { expect(sessions.byOwner(session)).toBe(false); })).toBeLessThan(20);
  // 写到一半的那行，等它写完再算。
  const line = row("user", "我自己来说一句");
  appendFileSync(codex, line.slice(0, 80));
  expect(sessions.byOwner(one())).toBe(false);
  appendFileSync(codex, line.slice(80));
  expect(sessions.byOwner(one())).toBe(true);
});

test("几千条会话记录，没变过的不重读；变了的马上看得到", async () => {
  const { home } = await owner();
  const at = (minutes: number) => new Date(now!.core.clock.now() - minutes * 60_000).toISOString();
  const put = (i: number, stop: string) => writeFileSync(join(home, `.xuanwu/agent-hooks/state-codex-many-${i}.json`), JSON.stringify({ session_id: `many-${i}`, cwd: home, prompt_at: at(30), stop_at: stop }));
  for (let i = 0; i < 300; i++) put(i, at(20));
  const sessions = openSessions({ home, rules: () => ({}), now: () => now!.core.clock.now() });
  expect(sessions.recent(7).length).toBe(302);
  const spy = spyOn(JSON, "parse");
  try { expect(sessions.recent(7).length).toBe(302); expect(spy.mock.calls.length).toBeLessThan(5); } finally { spy.mockRestore(); }
  put(7, at(1));
  expect(sessions.recent(7)[0].id).toBe("many-7");
});

test("日报读到超长工具输出时网页仍能响应，跨块的首问和末尾无换行的答复保留", async () => {
  const { home, codex, core, state } = await owner();
  state("codex", CODEX, join(home, "后台"), 8, 0);
  const end = core.clock.now(), sessions = openSessions({ home, rules: () => ({}), now: () => end });
  const row = (role: string, text: string) => JSON.stringify({ type: "response_item", timestamp: new Date(end - 1000),
    payload: { type: "message", role, phase: "final_answer", content: [{ type: "text", text }] } });
  writeFileSync(codex, row("user", "查验收结果").replace('"message"', '"message"' + " ".repeat(300_000)) + '\n{"type":"tool","output":"');
  const part = "a".repeat(1024 * 1024);
  for (let i = 0; i < 41; i++) appendFileSync(codex, part);
  appendFileSync(codex, '"}\n' + row("assistant", "已核实"));
  let served = false;
  const timer = setTimeout(() => { served = true; }, 0);
  try {
    const rows = await sessions.daily([end - 3600_000, end + 1]);
    expect(served).toBe(true);
    expect(rows.find(one => one.id === CODEX)).toMatchObject({ request: "查验收结果", result: "已核实" });
  } finally { clearTimeout(timer); }
});

/** 照 agy 1.6.4 自己存的样子。 */
const agyRows = (at: (minutes: number) => string) => [
  { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(20), content: "<USER_REQUEST>\n登录页为什么白屏\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 程序塞的\n</ADDITIONAL_METADATA>" },
  { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(19), thinking: "它怎么想的", tool_calls: [{ name: "run_command", args: {} }] },
  { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(18), content: "一大堆输出" },
  { step_index: 3, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", created_at: at(17), content: "<SYSTEM_MESSAGE>系统说的</SYSTEM_MESSAGE>" },
  { step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(16), content: "先查一下路由", tool_calls: [{ name: "run_command", args: {} }] },
  { step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(15), content: "路由写错了，已经改好" },
];
const AGY = "0113cde1-569c-4e3f-8cad-965bbe7ce253";

test("主人自己开的 agy：看得到在哪个项目、说了什么、最后怎么答的；程序塞的和它怎么想的不带，日报里也有", async () => {
  const { home, look, state, pack, core } = await owner();
  const at = (minutes: number) => new Date(core.clock.now() - minutes * 60_000).toISOString(), dir = join(home, `.gemini/antigravity-cli/brain/${AGY}/.system_generated/logs`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "transcript_full.jsonl"), when = new Date(at(1));
  const write = (rows: unknown[]) => { writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join("")); utimesSync(file, when, when); };
  write(agyRows(at));
  state("antigravity", AGY, join(home, "网站"), 20);
  expect(pack.working().find(one => one.id === AGY)).toEqual({ id: AGY, who: "Antigravity", cwd: join(home, "网站"), title: "登录页为什么白屏" });
  state("antigravity", AGY, join(home, "网站"), 20, 15);
  expect(pack.working().map(one => one.id)).not.toContain(AGY);
  const one = await look({ session: AGY.slice(0, 8) });
  for (const part of ["登录页为什么白屏", "Antigravity", "路由写错了，已经改好"]) expect(one).toContain(part);
  for (const part of ["程序塞的", "它怎么想的", "一大堆输出", "系统说的", "USER_REQUEST"]) expect(one).not.toContain(part);
  const sessions = openSessions({ home, rules: () => ({}), now: () => core.clock.now() }), mine = () => sessions.recent(7).find(row => row.id === AGY)!;
  expect(sessions.byOwner(mine())).toBe(true);
  const end = core.clock.now();
  expect((await sessions.daily([end - 3600_000, end + 1])).find(row => row.id === AGY)).toMatchObject({ agent: "antigravity", request: "登录页为什么白屏", result: "路由写错了，已经改好" });
  // 全程只有别的 AI 在叫它的，不算主人的。
  write([{ ...agyRows(at)[0], content: "<USER_REQUEST>\n[ocs wake] 有新消息\n</USER_REQUEST>" }]);
  expect(openSessions({ home, rules: () => ({}), now: () => core.clock.now() }).byOwner(mine())).toBe(false);
});

test("主人在 agy 里按 Esc 打断，hook 不会记停下：看它自己的会话总表，不再当成还在干活；再说一句又算在干活", async () => {
  const { home, state, pack, core } = await owner();
  const at = (minutes: number) => new Date(core.clock.now() - minutes * 60_000).toISOString(), root = join(home, ".gemini/antigravity-cli"), dir = join(root, `brain/${AGY}/.system_generated/logs`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "transcript_full.jsonl"), `${JSON.stringify(agyRows(at)[0])}\n`);
  const working = () => pack.working().some(one => one.id === AGY);
  state("antigravity", AGY, join(home, "网站"), 5);
  expect(working()).toBe(true);
  const db = new Database(join(root, "conversation_summaries.db"));
  db.run("create table conversation_summaries (conversation_id text primary key, status text, last_user_input_time datetime)");
  const table = (status: string, input: number) => db.run("insert or replace into conversation_summaries values (?, ?, ?)", [AGY, `CASCADE_RUN_STATUS_${status}`, at(input).replace("T", " ").replace("Z", "000000+00:00")]);
  // 表里还是上一轮的，这一轮刚开始。
  table("IDLE", 30);
  expect(working()).toBe(true);
  table("RUNNING", 30);
  expect(working()).toBe(true);
  table("IDLE", 5);
  expect(working()).toBe(false);
  state("antigravity", AGY, join(home, "网站"), 1);
  expect(working()).toBe(true);
  db.close();
});
