import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNodeContinuationPath } from "./nodeExecutor.ts";

const outsideRoots = async (): Promise<string> => { throw new Error("path is outside the node's allowed roots"); };

test("node continuation: roots first, else your own session under HOME; / and symlink escapes refused", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "xw-node-home-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "xw-node-out-")));
  const project = join(home, "Documents", "jiraCalendar");
  await mkdir(project, { recursive: true });
  await symlink(outside, join(home, "escape"));

  // 不在 roots 里、但在 HOME 下：放行（你自己在那开的会话）。
  expect(await resolveNodeContinuationPath(project, outsideRoots, home)).toBe(project);
  // 在 roots 里：照 roots 的结果。
  expect(await resolveNodeContinuationPath(outside, async path => path, home)).toBe(outside);
  // HOME 外、符号链接逃出 HOME、根目录、HOME 本身是 /：都拒绝。
  for (const path of [outside, join(home, "escape"), "/"]) await expect(resolveNodeContinuationPath(path, outsideRoots, home)).rejects.toThrow();
  await expect(resolveNodeContinuationPath(project, outsideRoots, "/")).rejects.toThrow();
});
