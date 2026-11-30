import { expect, test } from "bun:test";
import { mkdir, realpath, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs } from "../testing/harness.ts";
import { resolveContinuationPath, verifyNativeCodex } from "./nativeSessionPaths.ts";

const directory = useTempDirs("native-session-paths-");
const id = "019a1111-1111-7111-8111-111111111111";

test("cwd validates real paths and rejects symlink escapes", async () => {
  const root = await directory(), outside = await directory();
  await symlink(outside, join(root, "escape"));
  expect(await resolveContinuationPath(root, [root])).toBe(await realpath(root));
  await expect(resolveContinuationPath(join(root, "escape"), [root])).rejects.toThrow("允许范围");
  await expect(resolveContinuationPath("relative", [root])).rejects.toThrow();
});

test("Codex checks native metadata, last task and recent writes across app-server processes", async () => {
  const root = await directory(), home = join(root, "codex"), cwd = join(root, "project");
  await mkdir(join(home, "sessions"), { recursive: true }); await mkdir(cwd);
  const path = join(home, "sessions", "rollout.jsonl");
  const target = { agent: "codex" as const, session_id: id, cwd };
  const meta = JSON.stringify({ type: "session_meta", payload: { id, cwd, instructions: "x".repeat(40_000) } });
  const finished = `${meta}\n${JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } })}\n`;
  await writeFile(path, finished); await utimes(path, 1, 1);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(false);
  await writeFile(path, `${finished}${JSON.stringify({ type: "event_msg", payload: { type: "task_started" } })}\n`); await utimes(path, 1, 1);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(true);
  await writeFile(path, finished);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(true);
  await expect(verifyNativeCodex({ ...target, session_id: crypto.randomUUID() }, { path }, home)).rejects.toThrow("核验");
});
