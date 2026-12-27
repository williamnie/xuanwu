import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHands } from "./node/hands.ts";
import type { Coder } from "./code.ts";
import { type RunStep, readSteps } from "./codeSteps.ts";

/** 看代码活的过程：读干活那台上 Codex、Claude 自己存的对话。文件的样子照真的抄。 */
const root = mkdtempSync(join(tmpdir(), "xuanwu-steps-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse("2026-12-26T10:00:00.000Z");
const at = (second: number) => new Date(T0 + second * 1000).toISOString();
let count = 0;
const save = (rows: object[], name = `${++count}.jsonl`) => { const file = join(root, name); writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n"); return file; };
const codex = (second: number, item: object) => ({ timestamp: at(second), type: "event_msg", payload: { type: "item_completed", item } });
const told = (second: number, text: string) => codex(second, { type: "UserMessage", content: [{ type: "text", text }] });
const said = (second: number, text: string) => codex(second, { type: "AgentMessage", content: [{ type: "Text", text }] });
const ran = (second: number, command: string, exit: number | null, out = "") => codex(second, { type: "CommandExecution", command: ["/usr/bin/zsh", "-lc", command], exit_code: exit, status: exit ? "failed" : "completed", aggregated_output: out });
const brief = (steps: RunStep[]) => steps.map(one => [one.kind, one.text, one.ok]);

test("Codex：交代、说的话、命令和退出码、改了哪些文件，按先后列；它自己怎么想的、重复记的不列", async () => {
  const file = save([
    { timestamp: at(0), type: "session_meta", payload: { id: "x" } },
    told(1, "交代单：修空列表"),
    { timestamp: at(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "交代单：修空列表" }] } },
    codex(2, { type: "Reasoning", summary_text: ["心里话"] }),
    said(3, "先看测试"),
    { timestamp: at(3), type: "response_item", payload: { type: "message", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "先看测试" }] } },
    ran(4, "node --test", 1, "1 失败"),
    codex(5, { type: "FileChange", status: "completed", changes: { "/w/甲/sum.js": { type: "update" }, "/w/甲/test/new.js": { type: "add" }, "/别处/b.js": { type: "delete" } } }),
    codex(6, { type: "Extension", kind: "web.search", query: "node 空数组" }),
    ran(7, "node --test", 0, "全过"),
    said(8, "改好了"),
  ]);
  const { steps, cut } = await readSteps({ agent: "codex", file, cwd: "/w/甲" });
  expect(cut).toBe(0);
  expect(brief(steps)).toEqual([
    ["task", "交代单：修空列表", undefined], ["said", "先看测试", undefined], ["ran", "node --test", false],
    ["edited", "sum.js\ntest/new.js\n/别处/b.js", undefined], ["used", "web.search：node 空数组", undefined],
    ["ran", "node --test", true], ["said", "改好了", undefined]]);
  expect(steps[2]).toMatchObject({ at: T0 + 4000, out: "1 失败" });
});

test("Claude：命令和结果对得上号，没等到结果的不说成败；子 agent 和程序塞的话不算", async () => {
  const row = (second: number, type: string, content: unknown, more: object = {}) => ({ timestamp: at(second), type, message: { role: type, content }, ...more });
  const file = save([
    row(1, "user", "交代单：修空列表"),
    row(2, "assistant", [{ type: "thinking", thinking: "心里话" }, { type: "text", text: "先看测试" }]),
    row(3, "assistant", [{ type: "tool_use", id: "a", name: "Bash", input: { command: "bun test" } }, { type: "tool_use", id: "b", name: "Edit", input: { file_path: "/w/甲/sum.js" } }]),
    row(4, "user", [{ type: "tool_result", tool_use_id: "b", content: "ok" }, { type: "tool_result", tool_use_id: "a", is_error: true, content: [{ type: "text", text: "1 失败" }] }]),
    row(5, "assistant", [{ type: "text", text: "子 agent 的话" }], { isSidechain: true }),
    row(5, "user", "<system-reminder>别管这个</system-reminder>"),
    row(5, "user", "提醒", { isMeta: true }),
    row(6, "assistant", [{ type: "tool_use", id: "c", name: "Read", input: { file_path: "/w/甲/a.md" } }]),
    row(7, "assistant", [{ type: "tool_use", id: "d", name: "Bash", input: { command: "sleep 99" } }]),
  ]);
  const { steps } = await readSteps({ agent: "claude", file, cwd: "/w/甲" });
  expect(brief(steps)).toEqual([["task", "交代单：修空列表", undefined], ["said", "先看测试", undefined], ["ran", "bun test", false], ["edited", "sum.js", undefined], ["used", "Read：/w/甲/a.md", undefined], ["ran", "sleep 99", undefined]]);
  expect(steps[2].out).toBe("1 失败");
});

test("同一段对话派过几次，只列这一次的；主人后来自己接着聊的也不算", async () => {
  const file = save([told(1, "第一次"), said(2, "一好了"), told(100, "第二次"), said(101, "二在做"), said(110, "二好了"), told(200, "主人自己问的"), said(201, "答主人")]);
  const read = async (from?: number, to?: number) => (await readSteps({ agent: "codex", file, cwd: "/w", from: from && T0 + from * 1000, to: to && T0 + to * 1000 })).steps.map(one => one.text);
  expect(await read(0.5, 3)).toEqual(["第一次", "一好了"]);
  // 收尾的话有时比“做完了”晚写进文件一点。
  expect(await read(99, 109)).toEqual(["第二次", "二在做", "二好了"]);
  expect(await read(99)).toHaveLength(5);
});

test("长的只留最后两百步，说明省了多少；像密钥的盖掉；坏行跳过", async () => {
  const file = save([...Array.from({ length: 230 }, (_, i) => said(i + 1, `第 ${i + 1} 句`)), ran(300, "env", 0, "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 " + "长".repeat(9000))]);
  writeFileSync(file, "{坏的\n", { flag: "a" });
  const { steps, cut } = await readSteps({ agent: "codex", file, cwd: "/w" });
  expect([steps.length, cut]).toEqual([200, 31]);
  expect(steps.at(-1)!.out).not.toContain("abcdefghijklmnop");
  expect(steps.at(-1)!.out!.length).toBeLessThan(3000);
});

test("按活的编号找得到：读的是干活那家自己的对话；不让看的项目不给，读不了的说清楚", async () => {
  const home = join(root, "home"), thread = "01a2b040-f5cf-79d0-aa53-400f7888d1ad", project = join(home, "甲");
  mkdirSync(project, { recursive: true });
  let block: string[] = [];
  const coder = (id: string): Coder => ({ id, name: id, run: ({ step }) => { step({ thread: id === "codex" ? thread : `${id}-1`, said: "好了" }); return { done: Promise.resolve(), stop: () => Promise.resolve(true) }; } });
  const hands = await openHands({ dir: join(home, "x"), home, now: () => Date.now(), rules: () => ({ block }), coders: () => [coder("codex"), coder("claude"), coder("agy")], isolate: () => Promise.resolve(false) });
  const go = (id: string, agent: string) => new Promise<void>(yes => { hands.workers.get("code")!.start({ id, task: "改", args: { project, agent }, log: () => undefined, progress: () => undefined, finish: () => yes() }); });
  const day = join(home, ".codex/sessions/2026/12/25");
  mkdirSync(day, { recursive: true });
  await go("J1", "codex");
  const now = Date.now();
  const line = (ago: number, text: string) => ({ ...said(0, text), timestamp: new Date(now - ago).toISOString() });
  writeFileSync(join(day, `rollout-2026-12-25T18-49-36-${thread}.jsonl`), [line(60_000, "上一次的"), line(0, "这一次的")].map(one => JSON.stringify(one)).join("\n"));
  expect((await hands.steps("J1")).steps.map(one => one.text)).toEqual(["这一次的"]);
  block = [project];
  await expect(hands.steps("J1")).rejects.toThrow("不让看");
  block = [];
  await go("J3", "claude");
  await expect(hands.steps("J3")).rejects.toThrow("找不到");
  await go("J2", "agy");
  await expect(hands.steps("J2")).rejects.toThrow("只看得到结果");
  await expect(hands.steps("J9")).rejects.toThrow("J9");
});
