import { afterEach, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDesktopTurnMonitor } from "./desktopContinuationMonitor.ts";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { force: true, recursive: true }))); });

const row = (type: string, payload: Record<string, unknown>) => JSON.stringify({ type, payload }) + "\n";
const event = (type: string, turn_id: string, extra: Record<string, unknown> = {}) => row("event_msg", { type, turn_id, ...extra });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "desktop-rollout-"));
  roots.push(root);
  const target = { session_id: "thread-a", cwd: root };
  const dir = join(root, "sessions");
  await mkdir(dir);
  const path = join(dir, "original.jsonl");
  const meta = row("session_meta", { id: target.session_id, cwd: root, instructions: "x".repeat(150_000) });
  await writeFile(path, meta + event("task_complete", "target", { last_agent_message: "old entry before send" }));
  return { root, target, path, meta, prepare: () => prepareDesktopTurnMonitor(target, { path }, root) };
}

test("pre-send cursor catches an immediate finish by exact id even with large tools and later turns", async () => {
  const fixture = await setup();
  const monitor = await fixture.prepare();
  const largeTool = row("response_item", { type: "function_call_output", output: "x".repeat(3 * 1024 * 1024) });
  await appendFile(fixture.path, event("task_started", "target") + largeTool +
    event("task_started", "other") + event("task_complete", "other", { last_agent_message: "other answer" }) +
    event("task_complete", "target", { last_agent_message: "目标轮次回复" }) +
    event("task_complete", "latest", { last_agent_message: "later" }));
  expect(await monitor.wait("target")).toEqual({ status: "completed", text: "目标轮次回复" });
});

test("consumes partial UTF-8 lines and final assistant text without copying another turn", async () => {
  const fixture = await setup();
  const monitor = await fixture.prepare();
  await appendFile(fixture.path, event("turn_started", "target"));
  const response = Buffer.from(row("response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "准确" }] }));
  const split = response.indexOf("准") + 1;
  await appendFile(fixture.path, response.subarray(0, split));
  const result = monitor.wait("target", { pollMs: 1, timeoutMs: 1200 });
  await Bun.sleep(12);
  await appendFile(fixture.path, Buffer.concat([response.subarray(split), Buffer.from(event("turn_complete", "target"))]));
  expect(await result).toEqual({ status: "completed", text: "准确" });
});

test("interrupted, failed, and unconfirmed outcomes explain the next action", async () => {
  const fixture = await setup();
  const monitor = await fixture.prepare();
  await appendFile(fixture.path, event("turn_aborted", "interrupted") +
    event("error", "limited", { codex_error_info: { usage_limit_reached: true } }));
  expect(await monitor.wait("interrupted")).toMatchObject({ status: "failed", reason: expect.stringContaining("中断") });
  expect(await monitor.wait("limited")).toMatchObject({ status: "failed", reason: expect.stringContaining("额度") });
  expect(await monitor.wait("missing", { pollMs: 1, timeoutMs: 15 })).toMatchObject({ status: "failed", reason: expect.stringContaining("已送达") });
});

test("refuses a symlink outside the root, wrong thread, and replacement file with matching metadata", async () => {
  const fixture = await setup();
  const monitor = await fixture.prepare();
  await rename(fixture.path, join(fixture.root, "moved"));
  await symlink(join(fixture.root, "moved"), fixture.path);
  await expect(fixture.prepare()).rejects.toThrow("无法核验");
  await rm(fixture.path);
  await writeFile(fixture.path, fixture.meta + event("task_complete", "target", { last_agent_message: "injected" }));
  expect(await monitor.wait("target")).toMatchObject({ status: "failed", reason: expect.stringContaining("记录已移动") });
  await expect(prepareDesktopTurnMonitor({ ...fixture.target, session_id: "wrong" }, { path: fixture.path }, fixture.root)).rejects.toThrow("无法核验");
});
