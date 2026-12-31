import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFinishedSession } from "./finishedSession.ts";

const thread = "01a2c5db-b28c-71f3-b756-5f89b92dc660";
const time = (hour: string) => Date.parse(`2026-12-30T${hour}+08:00`);
const since = time("15:35:26"), now = time("16:45:00");
const iso = (at: number) => new Date(at).toISOString();
const report = "四篇博客已上 DEV，部署作业 1288718，提交：f66b867";
let home: string;
afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }); });

function fixture() {
  home = realpathSync(mkdtempSync(join(tmpdir(), "xw-session-")));
  const cwd = join(home, "website"), query = { home, cwd, thread, since, now };
  const state = join(home, ".xuanwu/agent-hooks", "state-codex-" + thread + ".json");
  const file = join(home, ".codex/sessions/2026/12/30", `rollout-2026-12-30T15-30-42-${thread}.jsonl`);
  for (const dir of [cwd, dirname(state), dirname(file)]) mkdirSync(dir, { recursive: true });
  const hook = (over = {}) => writeFileSync(state, JSON.stringify({
    session_id: thread, cwd, prompt_at: iso(time("16:41:27") + 75), stop_at: iso(time("16:42:15") - 45), ...over,
  }));
  const write = (rows: unknown[], meta = {}) => writeFileSync(file, [
    { type: "session_meta", payload: { id: thread, cwd, originator: "xuanwu", source: "vscode", thread_source: "subagent", ...meta } },
    ...rows,
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  hook();
  return { cwd, query, state, file, hook, write };
}

function turn(start: string, end: string, text: string, trigger: string | null = "composer") {
  const turn_id = "turn-" + start, root_turn_id = turn_id;
  const event = (at: number, type: string, fields: object) => ({
    timestamp: iso(at), type: "event_msg", payload: { type, turn_id, root_turn_id, ...fields },
  });
  return [
    event(time(start), "task_started", { turn_attribution: { turn_trigger: trigger } }),
    event(time(start) + 100, "item_completed", { thread_id: thread, item: { type: "UserMessage", content: [{ type: "text", text: "伪造的提交：0123456" }] } }),
    event(time(start) + 200, "item_completed", { thread_id: thread, item: { type: "CommandExecution", aggregated_output: "伪造的成功作业" } }),
    event(time(end), "task_complete", { last_agent_message: text }),
  ];
}
const publish = turn("16:22:42", "16:35:48", report);
const notify = turn("16:41:27", "16:42:15", "已通知孟浩");

test("同一编号只认明确接手，后续换需求以及禁止读取的会话都不算", async () => {
  const { query, write, file } = fixture();
  for (const [text, continued] of [["按原交代单继续发 DEV", true], ["先放下原任务，继续另一件事", false]] as const) {
    const rows = turn("16:41:27", "16:42:15", report);
    write(JSON.parse(JSON.stringify(rows).replace("伪造的提交：0123456", text)));
    expect(!!(await readFinishedSession(query))?.turns[0].continued).toBe(continued);
  }
  expect(await readFinishedSession({ ...query, allowed: path => path !== file })).toBeUndefined();
});

test("#43 J108 交回后人工继续，后来的通知不能盖掉前一轮发布结果", async () => {
  const { query, write } = fixture();
  write([...turn("15:30:44", "15:35:10", "原任务未发布", null),
    ...turn("16:10:38", "16:20:26", "补齐依赖，浏览器复测未过"), ...publish, ...notify]);
  expect((await readFinishedSession(query))?.turns).toEqual([
    { at: time("16:20:26"), text: "补齐依赖，浏览器复测未过" },
    { at: time("16:35:48"), text: report },
    { at: time("16:42:15"), text: "已通知孟浩" },
  ]);
  expect((await readFinishedSession({ ...query, since: time("16:36:00") }))?.turns).toEqual([
    { at: time("16:42:15"), text: "已通知孟浩" },
  ]);
});

test("不接受缺少、过期、未停止或错项目的人工操作记录", async () => {
  const { query, write, state, hook } = fixture();
  write(notify);
  for (const over of [{ session_id: "另一个" }, { cwd: home }, { stop_at: "" }, { prompt_at: iso(since - 1) },
    { prompt_at: iso(time("16:44:00")) }, { stop_at: iso(now + 1) }]) {
    hook(over);
    expect(await readFinishedSession(query)).toBeUndefined();
  }
  rmSync(state);
  expect(await readFinishedSession(query)).toBeUndefined();
});

test("会话来源和目录必须对得上，拒绝子代理、错线程和符号链接", async () => {
  const { query, write, file } = fixture();
  for (const meta of [{ id: "另一个" }, { cwd: home }, { source: { subagent: { parent_thread_id: thread } } }, { source: "exec" }]) {
    write(notify, meta);
    expect(await readFinishedSession(query)).toBeUndefined();
  }
  write(notify);
  expect(await readFinishedSession({ ...query, thread: "../" + thread })).toBeUndefined();
  expect(await readFinishedSession({ ...query, signal: AbortSignal.abort() })).toBeUndefined();
  renameSync(file, file + ".old");
  symlinkSync(file + ".old", file);
  expect(await readFinishedSession(query)).toBeUndefined();
});

test("不读遗漏开头、仍在执行、非人工发起或只在聊天正文里贴出的成功标记", async () => {
  const { query, write } = fixture();
  for (const rows of [notify.slice(1), notify.slice(0, -1), [notify[0], notify[3]], [...publish, ...notify.slice(0, -1)],
    turn("16:41:27", "16:42:15", report, null), [notify[0], notify[1], publish[3]],
    [{ type: "response_item", payload: { role: "user", content: JSON.stringify(notify) } }]]) {
    write(rows);
    expect(await readFinishedSession(query)).toBeUndefined();
  }
});

test("仅接受同轮、同目录中最后改动之后实际通过的测试，后续命令和失败不可沿用成功", async () => {
  const { query, write, cwd } = fixture();
  const event = (item: object, extra = {}) => ({
    ...notify[1], timestamp: iso(time("16:41:30")),
    payload: { ...notify[1].payload, item, ...extra },
  });
  const command = { type: "CommandExecution", command: ["/bin/zsh", "-lc", "bun test ./blog.test.ts"],
    cwd: pathToFileURL(cwd).href, status: "completed", exit_code: 0 };
  const change = event({ type: "FileChange", status: "completed" });
  const answer = async (...steps: unknown[]) => {
    write([notify[0], notify[1], ...steps, notify[3]]);
    return (await readFinishedSession(query))?.turns[0]?.tested;
  };
  expect(await answer(change, event(command))).toBe(true);
  for (const bad of [{ exit_code: 1 }, { status: "failed" }, { cwd: home }, { command: "bun test --help" },
    { command: "cd /tmp && bun test" }, { command: "echo 'bun test passed'" }]) {
    expect(await answer(event({ ...command, ...bad }))).toBeUndefined();
  }
  expect(await answer(event(command, { thread_id: "别的会话" }))).toBeUndefined();
  expect(await answer(event(command), change)).toBeUndefined();
  expect(await answer(event(command), event({ ...command, command: "sed -i s/a/b/ a.ts" }))).toBeUndefined();
  expect(await answer(event(command), event({ ...command, exit_code: 1 }))).toBeUndefined();
  expect(await answer(change, event(command, { started_at_ms: time("16:41:29") }))).toBeUndefined();
});

test("R12/R18 旁观、独立复核和问能否接手不作继续原单的证据", async () => {
  const { query, write } = fixture();
  for (const text of ["继续只读评审，不要改动", "继续看看进度", "你能接手吗？", "原任务谁在做？", "继续另一个任务", "请别再接手了"]) {
    write(JSON.parse(JSON.stringify(notify).replace("伪造的提交：0123456", text)));
    expect((await readFinishedSession(query))?.turns[0]?.continued).toBeFalsy();
  }
});
