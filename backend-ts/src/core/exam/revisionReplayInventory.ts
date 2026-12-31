import { createHash } from "node:crypto";
import { gitEnv, gitPrefix } from "../packages/node/inspectTarget.ts";

type Source = { name: string; path: string; commit: string };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** 仅用于本机隔离演练。仓库间不获取对象，不根据文件名把额外改动算进已交的提交。 */
function inspect(path: string) {
  const run = (...args: string[]) => Bun.spawnSync(["git", ...gitPrefix, ...args],
    { cwd: path, env: gitEnv, stderr: "pipe", stdout: "pipe", timeout: 5000 });
  const read = (...args: string[]) => {
    const result = run(...args);
    if (result.exitCode !== 0) throw new Error("离线仓库无法完整核实");
    return result.stdout;
  };
  const files = (...args: string[]) => read(...args).toString().split("\0").filter(Boolean);
  const diff = ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"];
  return {
    has: (oid: string) => run("cat-file", "-e", oid + "^{commit}").exitCode === 0,
    contains: (oid: string) => run("merge-base", "--is-ancestor", oid, "HEAD").exitCode === 0,
    snapshot: () => ({
      branch: read("rev-parse", "--abbrev-ref", "HEAD").toString().trim(),
      head: read("rev-parse", "--verify", "HEAD").toString().trim(),
      staged: files(...diff, "--cached", "--name-only", "-z"),
      unstaged: files(...diff, "--name-only", "-z"),
      untracked: files("ls-files", "--others", "--exclude-standard", "-z"),
      stagedDigest: digest(read(...diff, "--cached", "--binary")),
      unstagedDigest: digest(read(...diff, "--binary")),
    }),
  };
}

export function revisionInventory(main: string, sources: Source[]) {
  const integration = inspect(main);
  return sources.map(({ name, path, commit }) => {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error("需要完整提交号");
    const source = inspect(path);
    const state = !source.has(commit) ? "missing" : integration.has(commit) && integration.contains(commit) ? "already" : "candidate";
    return { name, commit, state, ...source.snapshot() };
  });
}
