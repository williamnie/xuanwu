import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core } from "./core.ts";
import { Store } from "./db.ts";
import { recoverTools } from "./legacyTools.ts";

const now = Date.parse("2026-12-31T10:10:12+08:00");
const iso = (ms: number) => new Date(now + ms).toISOString();
const session = "01a2ca06-7d51-70a1-afc5-20b23671c4cc";
const move = { issues: ["Issue #40", "Issue #41", "Issue #43"], to: "done", note: "主人确认已手动处理完成" };
const query = { issues: [40, 41, 43] };
const denied = "这件事没有通过程序验收，不能挪到完成";
const refused = "没做：只能选这次的看板任务或还没汇报的单，已处理的不再重复";
let dir: string, store: Store;
afterEach(() => { store?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-legacy-tools-")));
  store = new Store(join(dir, "xuanwu.db"));
  store.run("create table if not exists tool_results(call_id integer primary key)");
  const core = { store, options: { dir }, dead: false } as Core;
  const folder = join(dir, "sessions"), file = join(folder, iso(0).replace(/[:.]/g, "-") + "_" + session + ".jsonl");
  mkdirSync(folder);
  store.insert("inbox", { id: 440, who: "owner", name: "主人", channel: "网页", said_at: now, received_at: now,
    body: "我都手工完成了", state: "done", tries: 1, done_at: now + 9000 });
  store.insert("conversation", { at: now, turn: 378, how: "owner", channel: "网页", text: "我都手工完成了" });
  store.insert("conversation", { at: now + 9000, turn: 378, how: "reply", channel: "网页", text: "没改成" });
  const entry = (kind: string, ms: number, text: string, status?: string) =>
    store.insert("journal", { kind, at: now + ms, text, status, turn: 378 });
  entry("turn", 0, "#440 主人");
  const first = entry("call", 4000, JSON.stringify(move), "move_issue");
  entry("did", 4000, "Issue #40、Issue #41、Issue #43 挪到完成");
  const second = entry("call", 7000, JSON.stringify(query), "check_issue_reports");
  const call = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args });
  const assistant = (part: object) => ({ role: "assistant", stopReason: "toolUse", content: [part] });
  const answer = (id: string, name: string, text: string, durationMs: number) => ({
    role: "toolResult", toolCallId: id, toolName: name, isError: false, durationMs, content: [{ type: "text", text }],
  });
  const data = [
    { type: "session", version: 3, cwd: dir, id: session, timestamp: iso(0) },
    { type: "custom_message", customType: "letter", details: { mails: [440] }, timestamp: iso(5) },
    { type: "message", timestamp: iso(3999), message: assistant(call("a", "move_issue", { to: "done", issues: move.issues, note: move.note })) },
    { type: "message", timestamp: iso(4005), message: answer("a", "move_issue", denied, 5) },
    { type: "message", timestamp: iso(7000), message: assistant(call("b", "check_issue_reports", query)) },
    { type: "message", timestamp: iso(7001), message: answer("b", "check_issue_reports", refused, 0) },
    { type: "message", timestamp: iso(8999), message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "没改成" }] } },
  ].map((row, index) => index ? { ...row, id: "id" + index, parentId: index === 1 ? null : "id" + (index - 1) } : row);
  const write = (rows: unknown[]) => writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const run = async () => {
    const saved: unknown[] = [];
    await recoverTools(core, (id, value) => saved.push({ id, ...value }));
    return saved;
  };
  write(data);
  return { core, first, second, write, data, run, file, folder };
}

test("10:10 把请求写成完成的旧记录，按原会话恢复两次真实拒绝和耗时，不依据 did 判断成功", async () => {
  const x = setup();
  expect(await x.run()).toEqual([
    { id: x.first, result: denied, status: "failed", durationMs: 5 },
    { id: x.second, result: refused, status: "failed", durationMs: 0 },
  ]);
  expect(store.get("select count(*) n from journal")!.n).toBe(4);
});

test("只补缺的调用。Pi 未报错不足以证明旧插件成功，图片不抄入结果，缺耗时不猜", async () => {
  const x = setup();
  store.run("drop table tool_results");
  store.run("create table tool_results(call_id integer primary key)");
  store.insert("tool_results", { call_id: x.second });
  const rows = JSON.parse(JSON.stringify(x.data));
  const reply = rows[3].message;
  reply.content = [{ type: "text", text: "结果未知" }, { type: "image", data: "private" }];
  delete reply.durationMs;
  x.write(rows);
  expect(await x.run()).toEqual([{ id: x.first, status: "unknown", result: "结果未知", images: 1 }]);
  reply.isError = true;
  x.write(rows);
  expect(await x.run()).toEqual([{ id: x.first, status: "failed", result: "结果未知", images: 1 }]);
});

test("来源、信件、时间、调用顺序、参数、回执和会话分支均要吻合，不跨回合拼接", async () => {
  const x = setup();
  for (const corrupt of [
    (r: any[]) => { r[0].cwd = "/other"; }, (r: any[]) => { r[0].id = "foreign"; },
    (r: any[]) => { r[1].details.mails = [440, 441]; }, (r: any[]) => { r[1].timestamp = iso(-30000); },
    (r: any[]) => { r[2].message.content[0].arguments.to = "queued"; }, (r: any[]) => { r[2].message.role = "user"; },
    (r: any[]) => { r[3].message.toolCallId = "wrong"; }, (r: any[]) => { r[3].message.toolName = "look_history"; },
    (r: any[]) => { r[4].parentId = "id1"; }, (r: any[]) => { r[5].message.toolCallId = "a"; },
    (r: any[]) => { r[5].timestamp = iso(70000); }, (r: any[]) => { r.splice(5, 1); },
    (r: any[]) => { r.push(...r.slice(1)); },
  ]) {
    const rows = JSON.parse(JSON.stringify(x.data));
    corrupt(rows);
    x.write(rows);
    expect(await x.run(), String(corrupt)).toEqual([]);
  }
});

test("同一封信断线重放、仅主人可见的输入或隐藏回复，都不补写", async () => {
  const x = setup();
  store.run("update conversation set held=1 where how='reply'");
  expect(await x.run()).toEqual([]);
  store.run("update conversation set held=0 where how='reply'");
  store.insert("journal", { at: now + 40, kind: "turn", turn: 379, text: "#440 主人" });
  expect(await x.run()).toEqual([]);
});

test("不跟随会话文件和目录的符号链接，关闭后不回调", async () => {
  const x = setup();
  const outside = join(dir, x.file.slice(x.folder.length + 1));
  x.core.dead = true;
  expect(await x.run()).toEqual([]);
  x.core.dead = false;
  writeFileSync(outside, x.data.map(row => JSON.stringify(row)).join("\n") + "\n");
  rmSync(x.file);
  symlinkSync(outside, x.file);
  expect(await x.run()).toEqual([]);
  rmSync(x.folder, { recursive: true });
  symlinkSync(dir, x.folder);
  expect(await x.run()).toEqual([]);
});
