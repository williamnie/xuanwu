import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FAR, openShop, type Round, type Shop } from "../delivery/shopFixture.ts";
import { type Board, type BoardDetail, issuesPackage } from "./issues.ts";

setDefaultTimeout(25_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });

function attach(x: Shop) {
  const issues = issuesPackage({ dir: join(x.dir, "issues"), now: () => x.b.clock.now(), home: name => x.nodes.homeOf(name), own: () => undefined });
  x.b.core.plug(issues);
  const board = () => (issues.page!.view() as Board).issues;
  const detail = (id = 1) => issues.page!.show!(String(id)) as BoardDetail;
  const move = (to: string) => issues.page!.press({ act: "move", issues: [1], to });
  return { issues, board, detail, move };
}
const ai = ({ repo, n, ran }: Round) => {
  repo.append("export.txt", `第${n}步\n`);
  ran();
  return `改好了第${n}步\n提交：${repo.commit("修首页", "export.txt")}`;
};

for (const far of [false, true]) test(`${far ? "执行机" : "本机"}从聊天派代码活后，原单在看板、手机和命令行可查，验收后才进完成`, async () => {
  const x = shop = await openShop({ ai, far }), { board, detail, issues } = attach(x);
  await x.ask("合并首页更新", { agent: "codex" });
  await x.done();
  expect(board()).toHaveLength(1);
  expect(board()[0]).toMatchObject({ id: 1, title: "合并首页更新", machine: far ? FAR : "本机", project: "~/repo", agent: "codex", job: "J1", status: "doing" });
  expect(board()[0].note).toContain("验收");
  expect((issues.outside!({ act: "show", issue: "Issue #1" }, "本机") as { text: string }).text).toContain("改好了第1步");
  expect((await issues.phone!.ask("issues/1"))?.value).toMatchObject({ issue: { status: "doing" }, result: expect.stringContaining("改好了第1步") });
  await x.accept();
  expect(board()[0].status).toBe("done");
  expect(detail().body).toContain("合并首页更新");
  expect(detail().runs.map(run => run.job)).toEqual(["J1"]);
  expect(detail().commits[0].hash).toBe(x.repo.short(x.repo.head()));
  expect(issues.finished(0, x.b.clock.now() + 100)).toEqual([]); // 日报已有任务结果，不能算两次
  expect(x.asks).toHaveLength(1);
});

test("同一待办的补验、明确续接和自动补做都记在原卡，重复同步和重启不能多派", async () => {
  const x = shop = await openShop({ ai }), first = attach(x), todo = x.b.todo(true, "首页");
  const ask = async (task: string, more: object = {}) => {
    const turn = await x.b.turn("owner", task, { todo });
    x.b.core.gate.request("job_code", { task, project: "~/repo", ...more }, turn);
    x.b.end();
    await x.b.pass(6);
  };
  await ask("改首页");
  await x.done();
  x.judge("fail", "还缺一个按钮");
  await x.until(() => expect(x.now()?.jobRef).toBe("J2"));
  await x.accept();
  expect(first.board()).toHaveLength(1);
  expect(first.board()[0].todo).toBe(todo);
  expect(first.detail().runs.map(run => run.job)).toEqual(["J1", "J2"]);
  await ask("再检查按钮", { continue: "J2" });
  await x.accept();
  await ask("补上字体");
  await x.accept();
  x.b.core.pull("issues");
  await x.b.reboot();
  const again = attach(x);
  for (let i = 0; i < 3; i++) x.b.core.tick();
  expect(again.board()).toHaveLength(1);
  expect(again.detail().issue).toMatchObject({ id: 1, status: "done", title: "改首页", job: "J4" });
  expect(again.detail().history.some(line => line.text.includes("再检查按钮"))).toBe(true);
  expect(again.detail().runs.map(run => run.job)).toEqual(["J1", "J2", "J3", "J4"]);
  expect(again.detail().result).toContain("改好了第4步");
  expect(x.asks).toHaveLength(4);
});

test("还没获准不建卡；看板关闭期间做完，接回后只补记录，不开第二份", async () => {
  const x = shop = await openShop({ ai }), initial = attach(x);
  x.b.core.gate.request("job_code", { project: "~/repo", task: "修首页" }, await x.b.turn("other", "请修首页"));
  expect(x.b.state(1)).toBe("card");
  expect(initial.board()).toHaveLength(0);
  x.b.core.gate.decline(1);
  x.b.core.pull("issues");
  await x.ask("修首页");
  await x.accept();
  const { board, detail } = attach(x);
  expect(board()).toHaveLength(1);
  expect(detail().issue.status).toBe("done");
  expect(x.asks).toHaveLength(1);
});

test("看板取消聊天来的任务要停原任务，迟到的回执不能把它挪回待定", async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const x = shop = await openShop({ ai: async () => { await wait; return "没提交：停了"; } });
  const { board, move } = attach(x);
  try {
    await x.ask("改首页");
    await x.until(() => expect(x.asks).toHaveLength(1));
    expect(board()[0]).toMatchObject({ job: "J1", status: "doing", running: true });
    await move("cancelled");
    expect(x.now()?.phase).toBe("stopped");
  } finally { release(); }
  await x.b.pass(20);
  expect(board()[0].status).toBe("cancelled");
  expect(x.asks).toHaveLength(1);
});

test("没做成的聊天任务显示原因，主人从看板重新排队才开工，普通看板单不再投一张", async () => {
  const x = shop = await openShop({ ai: round => { if (round.n === 1) throw new Error("依赖没有装好"); return ai(round); } });
  const { board, move, issues } = attach(x);
  await x.ask("改首页");
  await x.until(() => expect(["blocked", "failed"]).toContain(x.now()?.phase ?? ""));
  expect(board()[0]).toMatchObject({ status: "needs_user", note: expect.any(String) });
  expect(board()[0].note.length).toBeGreaterThan(0);
  await x.b.pass(60);
  expect(x.asks).toHaveLength(1);
  await move("queued");
  await x.until(() => expect(x.asks).toHaveLength(2));
  await x.accept();
  await x.b.pass(1);
  await issues.page!.press({ act: "create", goal: "改说明", project: "~/repo", queue: true });
  await x.until(() => expect(x.asks).toHaveLength(3));
  await x.accept();
  await x.b.pass(1);
  expect(board().map(one => one.id).sort()).toEqual([1, 2]);
  expect(board().every(one => one.status === "done")).toBe(true);
});

test("对话任务还在验收时，不能借看板补做再派一遍", async () => {
  const x = shop = await openShop({ ai }), { move, board } = attach(x);
  await x.ask("改首页");
  await x.done();
  await expect(move("queued")).rejects.toThrow("验收");
  expect(board()).toHaveLength(1);
  expect(x.now()?.jobRef).toBe("J1");
  await x.accept();
  expect(x.asks).toHaveLength(1);
});

test("初次启用看板不搬回早已结束的历史，之后两件不同的事不会因为同名而合并", async () => {
  const x = shop = await openShop({ ai });
  await x.ask("原来的事");
  await x.accept();
  const { board } = attach(x);
  expect(board()).toHaveLength(0);
  for (const one of [1, 2]) {
    await x.ask("核对首页版本");
    await x.accept();
    expect(board()).toHaveLength(one);
  }
  expect(board().map(item => item.job).sort()).toEqual(["J2", "J3"]);
  expect(x.asks).toHaveLength(3);
});

test("按执行机的主目录认路径，含 .. 的同一项目不能卡住看板或另开一张", async () => {
  const x = shop = await openShop({ ai }), { board } = attach(x), todo = x.b.todo(true, "首页");
  for (const project of ["~/repo/sub/..", x.repo.path]) {
    const turn = await x.b.turn("owner", "改首页", { todo });
    x.b.core.gate.request("job_code", { task: "改首页", project }, turn);
    x.b.end();
    await x.b.pass(6);
    await x.accept();
    expect(board()).toHaveLength(1);
    expect(board()[0]).toMatchObject({ id: 1, project: "~/repo", status: "done" });
  }
});
