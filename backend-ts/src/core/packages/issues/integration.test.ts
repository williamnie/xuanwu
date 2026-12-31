import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Host } from "../../package.ts";
import { workshop } from "../delivery/shopFixture.ts";
import { Book } from "./book.ts";
import { issueFixture } from "./issueFixture.ts";
import { issuesPackage } from "./issues.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("R28 跨机依赖即使主人手动点完也没有集成依据，同机普通任务照常派", async () => {
  const lab = await issueFixture(dirs);
  try {
    await lab.plan({}, { machine: "本机", after: ["k1"] }, { after: ["k1"] });
    await lab.drag([1], "queued");
    await lab.finish("J1");
    await lab.drag([1], "done");
    await lab.drag([2, 3], "queued");
    expect(lab.at(2)).toBe("queued");
    expect(lab.why(2)).toContain("集成");
    expect(lab.at(3)).toBe("doing");
    expect(lab.jobs.size).toBe(2);
  } finally { lab.bench.dispose(); }
});

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "handoff-board-")));
  dirs.push(dir);
  const repo = workshop(dir);
  repo.git("init", "-qb", "main");
  repo.git("config", "user.name", "Fixture");
  repo.git("config", "user.email", "fixture@example.invalid");
  repo.write("first", "a");
  const base = repo.commit("共同基线", "first");
  repo.write("a", "a");
  const a = repo.commit("模块 A", "a");
  repo.write("b", "b");
  const b = repo.commit("模块 B", "b");
  repo.write("c", "c");
  const head = repo.commit("整合", "c");
  const now = () => 1, home = () => dir;
  const book = new Book(dir, now, home);
  book.create(["甲", "乙", "本机"].map((machine, i) => ({ title: machine, project: dir, machine,
    body: "交付\n## 验收标准\n验证", key: "k" + i, after: i === 2 ? ["k0", "k1"] : [] })), { by: "测试", machine: "本机" });
  for (const id of [1, 2, 3]) book.set(id, { status: id === 3 ? "queued" : "done", act: "A" + id, nodded: 1,
    ...(id === 3 ? { queued: 1 } : { deliveryId: "D" + id, deliveryVersion: 2, job: "J" + id }) });
  let starts = 0, current = a;
  const open = () => {
    const board = issuesPackage({ dir, now, home, own: () => undefined });
    board.open!({
      changeJob(job: string) {
        const id = Number(job.slice(1)), oid = id === 1 ? current : b;
        return id > 2 ? undefined : { deliveryId: "D" + id, version: 2, jobRef: job, phase: "delivered",
          issue: { id, rev: 1, act: "A" + id }, candidate: { head: oid, commits: [{ oid }] }, verdict: { items: [{ verdict: "pass" }] } };
      },
      async byHand(name: string, args: object) {
        const res = await board.actions.find(action => action.name === name)!.run(args, "A8");
        if (!res.ok) throw new Error(res.text);
        return res.text;
      },
      defaultAgent: () => "codex", job: () => ({ state: "running" }), start() { starts++; return "J3"; },
      lacks: () => undefined, changed() {}, quotaPaused: () => false, tell() {},
    } as unknown as Host);
    board.tick!();
    return board;
  };
  const board = open();
  const snapshot = () => board.page!.show!("integration?issue=3") as { basis: string };
  const permit = (change: object = {}) => board.page!.press({ act: "integration", issue: 3, batch: "实验", basis: snapshot().basis,
    base, head, transfer: true, merge: true, checks: "组合验收通过", release: true,
    mapping: [{ issue: 1, source: current, integrated: current }, { issue: 2, source: b, integrated: b }], ...change });
  return { repo, open, board, book, a, b, head, permit, snapshot, starts: () => starts, source: (oid: string) => current = oid };
}

test("R28 缺对象、祖先、整合记录、合并许可、明确放行任一项都不能启动。只读验证后重启不重派", async () => {
  const x = setup();
  expect(x.starts()).toBe(0);
  const { basis } = x.snapshot();
  for (const args of [{ merge: false }, { transfer: false }, { mapping: [] }, { base: x.b }, { head: x.a }, { checks: "" }])
    await expect(x.permit(args)).rejects.toThrow();
  x.source("a".repeat(40));
  await expect(x.permit()).rejects.toThrow();
  x.source(x.a);
  await x.permit({ release: false });
  expect(x.starts()).toBe(0);
  expect(x.book.get(3).waiting).toContain("放行");
  x.source(x.b);
  await expect(x.permit({ basis })).rejects.toThrow();
  x.source(x.a);
  await x.permit();
  expect(x.starts()).toBe(1);
  x.open();
  expect(x.starts()).toBe(1);
  expect(x.repo.head()).toBe(x.head);
  expect(x.book.history(3).some(row => row.text.includes(x.head))).toBe(true);
});

test("R28 核实通过后集成头或前置卡改版，已保存的许可失效", async () => {
  const x = setup();
  expect(x.starts()).toBe(0);
  await x.permit({ release: false });
  const basis = x.snapshot().basis;
  x.book.set(1, { rev: 2 });
  await expect(x.permit({ basis })).rejects.toThrow();
  x.book.set(1, { rev: 1 });
  x.repo.write("unrelated", "new");
  x.repo.commit("变化", "unrelated");
  await expect(x.permit()).rejects.toThrow();
  expect(x.starts()).toBe(0);
});

test("R28 撤回集成许可后重放先前页面的放行请求不能开工", async () => {
  const x = setup();
  await x.permit({ release: false });
  const stale = x.snapshot();
  await x.board.page!.press({ act: "integration", issue: 3, revoke: true, basis: stale.basis });
  await expect(x.permit({ basis: stale.basis })).rejects.toThrow();
  expect(x.starts()).toBe(0);
});
