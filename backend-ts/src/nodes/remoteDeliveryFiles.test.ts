import { expect, test } from "bun:test";
import { chmod, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { installCoreNodeReadProxy } from "./coreNodeReadProxy.ts";
import { remoteProjectCwd } from "./projectLocation.ts";
import { readRemoteDeliveryFiles } from "./remoteDeliveryFiles.ts";
import { TEST_ADMIN_TOKEN, useTestNodeHub, waitUntil } from "../../test-support/nodes/testing.ts";

const startNodeHub = useTestNodeHub();

async function fixture() {
  const node = await startNodeHub();
  const repo = await realpath(join(node.allowed, "repo"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    if (result.exitCode) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git("init", "-q");
  await writeFile(join(repo, "tracked.txt"), "original\n");
  await mkdir(join(repo, "deleted"));
  await writeFile(join(repo, "deleted", "file.txt"), "original\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const baseline = git("rev-parse", "HEAD");
  const cwd = remoteProjectCwd(node.nodeId, repo);
  const read = (paths: string[]) => readRemoteDeliveryFiles(cwd, paths, baseline);
  return { ...node, baseline, cwd, git, read, repo };
}

test("node delivery reads preserve binary bytes, executable mode, symlink text and deleted directories", async () => {
  const f = await fixture();
  const binary = Buffer.from([0, 255, 128, 10]);
  await writeFile(join(f.repo, "binary"), binary);
  await writeFile(join(f.repo, "script"), "#!/bin/sh\n");
  await chmod(join(f.repo, "script"), 0o755);
  await rm(join(f.repo, "deleted"), { recursive: true });
  // 目标可在仓库外，也可以不存在；只上传链接本身的文本。
  await symlink("../../outside", join(f.repo, "link"));
  const before = f.git("status", "--porcelain=v1");
  const refs = f.git("show-ref");
  const index = await Bun.file(join(f.repo, ".git/index")).arrayBuffer();
  expect(await f.read(["binary", "script", "link", "deleted/file.txt"])).toEqual([
    { path: "binary", mode: "100644", content: binary.toString("base64") },
    { path: "script", mode: "100755", content: Buffer.from("#!/bin/sh\n").toString("base64") },
    { path: "link", mode: "120000", content: Buffer.from("../../outside").toString("base64") },
    { path: "deleted/file.txt", mode: "100644", content: null }
  ]);
  expect(f.git("status", "--porcelain=v1")).toBe(before);
  expect(f.git("show-ref")).toBe(refs);
  expect(await Bun.file(join(f.repo, ".git/index")).arrayBuffer()).toEqual(index);
});

test("node delivery rejects unsafe paths, unchanged files, ignored files and roots outside allowedRoots", async () => {
  const f = await fixture();
  for (const path of ["../outside", "/etc/passwd", ".git/config", "a/../tracked.txt", "a\\b", "a\0b", ".env", "credentials.json"]) {
    await expect(f.read([path])).rejects.toThrow("unsafe");
  }
  await expect(f.read(["tracked.txt"])).rejects.toThrow("Git changed file list");
  await writeFile(join(f.repo, ".gitignore"), "ignored.txt\n");
  await writeFile(join(f.repo, "ignored.txt"), "ignored");
  await expect(f.read(["ignored.txt"])).rejects.toThrow("Git changed file list");
  await expect(readRemoteDeliveryFiles(remoteProjectCwd(f.nodeId, dirname(f.allowed)), ["x"], f.baseline)).rejects.toThrow("allowed roots");
  await expect(readRemoteDeliveryFiles(remoteProjectCwd(f.nodeId, join(f.repo, "deleted")), ["file.txt"], f.baseline)).rejects.toThrow("repository root");
  await expect(f.read(Array.from({ length: 101 }, (_, i) => `file-${i}`))).rejects.toThrow("100 distinct files");
});

test("node delivery rejects directory symlinks escaping the repository, including deleted paths", async () => {
  const f = await fixture();
  const outside = join(dirname(f.allowed), "outside");
  await mkdir(outside);
  await writeFile(join(outside, "file.txt"), "outside secret");
  await rm(join(f.repo, "deleted"), { recursive: true });
  await symlink(outside, join(f.repo, "deleted"));
  await expect(f.read(["deleted/file.txt"])).rejects.toThrow("escapes repository");
  await rm(join(outside, "file.txt"));
  await expect(f.read(["deleted/file.txt"])).rejects.toThrow("escapes repository");
  await rm(join(f.repo, "deleted"));
  await symlink(join(outside, "missing"), join(f.repo, "deleted"));
  await expect(f.read(["deleted/file.txt"])).rejects.toThrow("dangling link");
});

test("node delivery enforces per-file and total byte limits through the real transport", async () => {
  const f = await fixture();
  await writeFile(join(f.repo, "large"), Buffer.alloc(1024 * 1024 + 1));
  await expect(f.read(["large"])).rejects.toThrow("1 MiB");
  const paths = ["one", "two", "three", "four", "five"];
  for (const path of paths) await writeFile(join(f.repo, path), Buffer.alloc(1024 * 1024));
  const files = await f.read(paths.slice(0, 4));
  expect(files).toHaveLength(4);
  expect(Buffer.from(files[0]!.content!, "base64").length).toBe(1024 * 1024);
  await expect(f.read(paths)).rejects.toThrow("4 MiB");
});

test("node delivery includes committed changes since the supplied Git baseline", async () => {
  const f = await fixture();
  await writeFile(join(f.repo, "tracked.txt"), "committed\n");
  f.git("add", "tracked.txt");
  f.git("commit", "-qm", "change");
  expect(await f.read(["tracked.txt"])).toEqual([
    { path: "tracked.txt", mode: "100644", content: Buffer.from("committed\n").toString("base64") }
  ]);
});

test("delivery reads cross the Core proxy and fail explicitly when the node is offline", async () => {
  const f = await fixture();
  await writeFile(join(f.repo, "tracked.txt"), "changed\n");
  const uninstall = installCoreNodeReadProxy({ coreAddr: f.baseUrl, authToken: () => TEST_ADMIN_TOKEN });
  try {
    expect(await f.read(["tracked.txt"])).toEqual([
      { path: "tracked.txt", mode: "100644", content: Buffer.from("changed\n").toString("base64") }
    ]);
    await expect(f.read(["../outside"])).rejects.toThrow("unsafe");
    f.agent.stop();
    await waitUntil(() => !f.hub.isOnline(f.nodeId));
    await expect(f.read(["tracked.txt"])).rejects.toThrow("offline");
  } finally {
    uninstall();
  }
});
