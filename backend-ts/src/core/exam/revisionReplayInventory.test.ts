import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../db.ts";
import { inspectRecovery } from "../recovery/inspect.ts";
import { workshop } from "../packages/delivery/shopFixture.ts";

test("R48 离线盘点区分已合入、源端缺对象和未提交补丁，保留原索引、工作目录、取消和待定", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-r48-"));
  try {
    const init = (name: string) => {
      const path = join(dir, name);
      mkdirSync(path);
      const repo = workshop(path);
      repo.git("init", "-qb", "main");
      repo.git("config", "user.name", "Fixture");
      repo.git("config", "user.email", "fixture@example.invalid");
      repo.write("base", name);
      repo.commit("基线", "base");
      return repo;
    };
    const main = init("main"), offline = init("missing"), author = init("author");
    main.write("a", "已经接收");
    const accepted = main.commit("接收 A", "a");
    main.write("b", "后续");
    main.commit("后续工作", "b");
    author.write("c", "提交");
    const submitted = author.commit("交回", "c");
    author.write("c", "准备提交");
    author.git("add", "c");
    author.write("c", "继续修改");
    author.write("extra", "未跟踪");
    const home = join(dir, "snapshot"), boardDir = join(home, "plugins/issues");
    mkdirSync(boardDir, { recursive: true });
    new Store(join(home, "xuanwu.db")).close();
    const board = new Database(join(boardDir, "issues.db"), { create: true });
    board.run("create table issues(id integer primary key, status text); insert into issues values(49,'cancelled'),(50,'triage')");
    board.close();
    const fingerprint = () => ["main/.git/HEAD", "main/.git/index", "main/a", "main/b", "missing/.git/index",
      "author/.git/HEAD", "author/.git/index", "author/c", "author/extra", "snapshot/xuanwu.db", "snapshot/plugins/issues/issues.db"]
      .map(file => createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"));
    const before = fingerprint();
    const { revisionInventory } = await import("./revisionReplayInventory.ts");
    const sources = [{ name: "本机", path: main.path, commit: accepted },
      { name: "离线", path: offline.path, commit: submitted }, { name: "独立", path: author.path, commit: submitted }];
    const report = revisionInventory(main.path, sources);
    expect(report.map(row => [row.name, row.state])).toEqual([["本机","already"],["离线","missing"],["独立","candidate"]]);
    expect(report[2]).toMatchObject({ branch: "main", head: submitted, staged: ["c"], unstaged: ["c"], untracked: ["extra"] });
    expect(report[2].stagedDigest).not.toBe(report[2].unstagedDigest);
    expect(revisionInventory(main.path, sources)).toEqual(report);
    const snapshot = inspectRecovery(home);
    expect(snapshot).toMatchObject({ outstandingJobs: [], pendingApproval: [], board: { pending: [50], cancelled: [49], running: [], queued: [] } });
    expect(fingerprint()).toEqual(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
