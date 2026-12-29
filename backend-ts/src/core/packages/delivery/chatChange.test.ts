import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { facts } from "../daily/facts.ts";
import { buildTools } from "../../tools.ts";
import { FAR, openShop, type Round, type Shop, type ShopOptions } from "./shopFixture.ts";

setDefaultTimeout(25_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });
const ai = ({ n, ran, repo }: Round) => {
  ran("cd astro-site && npm run build:i18n");
  ran("cd astro-site && node check-home.mjs");
  if (n > 1) return "补验通过\n没提交：只验证原来的版本";
  repo.edit();
  return "提交：" + repo.commit("改首页", "export.txt");
};
const open = async (more: Partial<ShopOptions> = {}) => shop = await openShop({ ai, ...more });
const count = (x: Shop) => x.b.core.store.get("select count(*) n from jobs where kind='code'")!.n;
async function ask(x: Shop, todo: number, task: string, args: Record<string, unknown>) {
  const turn = await x.b.turn("owner", task, { todo });
  x.b.core.gate.request("job_code", { task, ...args }, turn);
  x.b.end();
  await x.b.pass(6);
}

for (const far of [false, true]) test((far ? "执行机" : "本机") + "：续接只写原编号就能补验，仍是原来的项目和会话，重新核对本次范围", async () => {
  const x = await open({ far }), todo = x.b.todo(true, "首页");
  await ask(x, todo, "合并首页", { project: "~/repo", ...(far ? { machine: FAR } : {}) });
  const first = await x.done();
  expect(first.evidence).toHaveLength(2);
  await x.accept();
  await ask(x, todo, "接着检查首页，不要提交", { continue: "J1" });
  expect(count(x)).toBe(2);
  const next = await x.done();
  expect(next.limit).toBe("local");
  expect(next.attemptId).not.toBe(first.attemptId);
  expect(x.asks[1]).toMatchObject({ cwd: x.asks[0].cwd, thread: "原来的对话", requireExistingSession: true });
  const args = JSON.parse(x.b.core.gate.row(2).args);
  expect(args.project).toBe("~/repo");
  expect(args.machine).toBe(far ? FAR : undefined);
  expect(x.asks[1].prompt).toContain("不要提交");
  expect(x.orders).toHaveLength(0);
});

test("换了交代也不能给同一待办的同一项目再开一个活，验收后可以接着办", async () => {
  const x = await open(), todo = x.b.todo(true, "官网首页");
  await ask(x, todo, "合并首页", { project: "~/repo" });
  await x.done();
  await ask(x, todo, "再查首页构建", { project: "~/repo" });
  expect(count(x)).toBe(1);
  expect(x.b.state(2)).toBe("failed");
  expect(x.b.core.journal.receiptOf(2)).toContain("J1");
  await x.accept();
  await ask(x, todo, "接着确认", { project: "~/repo", continue: "J1" });
  await x.done();
  expect(x.asks).toHaveLength(2);
});

test("不能借续接换项目、换待办、换执行者或抢还没验完的会话", async () => {
  const x = await open(), todo = x.b.todo(true, "首页"), other = x.b.todo(true, "别的事");
  await ask(x, todo, "合并首页", { project: "~/repo" });
  await x.done();
  await ask(x, todo, "提前再开", { continue: "J1", project: "~/repo" });
  expect(count(x)).toBe(1);
  await x.accept();
  await ask(x, other, "另一件事", { continue: "J1" });
  await ask(x, todo, "换项目", { continue: "J1", project: "~/different" });
  await ask(x, todo, "换执行者", { continue: "J1", agent: "claude" });
  expect(count(x)).toBe(1);
  expect(x.asks).toHaveLength(1);
});

test("发布方式未核清：不能记成开工成功，也不重复派。补齐以后再试仍能正常开工", async () => {
  const x = await open({ trigger: "unknown" }), todo = x.b.todo(true, "首页发 DEV");
  const args = { project: "~/repo", then: "deploy" };
  await ask(x, todo, "合并更新并发布 DEV", args);
  expect(await x.stopped()).toContain("上线方式");
  expect(x.b.core.jobs.row(1).state).toBe("failed");
  expect(x.b.core.journal.receiptOf(1)).not.toContain("开工了");
  await ask(x, todo, "改成手动发布 DEV", args);
  expect(count(x)).toBe(1);
  expect(x.b.core.journal.receiptOf(2)).toContain("J1");
  expect(x.asks).toHaveLength(0);
  x.register("manual");
  await ask(x, todo, "已确认设置，合并更新并发布 DEV", args);
  expect((await x.accept()).phase).toBe("ready");
  expect(x.asks).toHaveLength(1);
  expect(x.orders).toHaveLength(0);
  expect(x.pushed).toHaveLength(0);
});

test("项目没填上线资料，说明具体分支和缺项；仅本地合并不受影响", async () => {
  const x = await open(), todo = x.b.todo(true, "合并首页");
  x.repo.git("switch", "-qc", "app-dev");
  await ask(x, todo, "合并首页发 DEV", { project: "~/repo", then: "deploy" });
  const reason = await x.stopped();
  expect(reason).toContain("app-dev");
  expect(reason).toContain("推送和上线");
  await ask(x, todo, "合并后手动发 DEV", { project: "~/repo", then: "deploy" });
  expect(count(x)).toBe(1);
  await ask(x, todo, "只在本地合并", { project: "~/repo" });
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.asks).toHaveLength(1);
  expect(x.orders).toHaveLength(0);
});

test("只报合并号，玄武也能用 look_code 看见新合进来的内容", async () => {
  const x = await open({ ai({ repo }) {
    repo.git("switch", "-qc", "homepage");
    repo.write("home.html", "<p>新首页</p>\n");
    repo.commit("新首页", "home.html");
    repo.git("switch", "-q", "main");
    repo.git("merge", "--no-ff", "-qm", "合并", "homepage");
    return "提交：" + repo.head();
  } });
  await x.ask("合并首页");
  await x.done();
  const look = await x.b.core.actions.get("look_code")!.run({ job: "J1" }, "", undefined, x.b.core.journal.log({}));
  expect(look.text).toContain("+<p>新首页</p>");
});

async function submit(x: Shop, args: object) {
  const tool = buildTools(x.b.core).find(t => t.name === "job_code")!;
  const got = await tool.execute("", args as never, undefined, undefined, undefined as never);
  return (got.content[0] as { text: string }).text;
}

test("原任务还在核对项目时定好续接，交活后参数不变，省略待办也能找到原任务", async () => {
  const x = await open(), todo = x.b.todo(true, "首页");
  const turn = await x.b.turn("owner", "合并首页", { todo });
  x.b.core.gate.request("job_code", { project: "~/repo", task: "合并首页" }, turn);
  const act = x.b.core.actions.get("job_code")!, args = { task: "补验首页", continue: "J1" };
  const early = act.tidy!(args);
  x.b.end();
  await x.accept();
  expect(act.tidy!(args)).toEqual(early);
  await x.b.turn("owner", "接着补验首页");
  await submit(x, args);
  await x.b.pass(6);
  expect(x.b.core.gate.row(2).todo).toBe(todo);
  expect(count(x)).toBe(2);
  await x.accept();
  x.b.core.todos.stop(todo);
  await x.b.turn("owner", "再检查一下");
  expect(await submit(x, { task: "再检查一下", continue: "J2" })).toContain("已经停了");
  expect(count(x)).toBe(2);
});

test("同一待办换个路径写法重发，发布资料没变时不再出确认卡", async () => {
  const x = await open(), todo = x.b.todo(true, "合并首页");
  x.repo.git("switch", "-qc", "app-dev");
  await ask(x, todo, "更新并发布", { project: "~/repo", then: "deploy" });
  await x.stopped();
  await x.b.turn("result", "没能开工", { todo, followsUp: true });
  const result = await submit(x, { task: "这次请手动部署 DEV", project: x.repo.path + "/", then: "deploy" });
  expect(result).toContain("J1");
  expect(result).toContain("app-dev");
  expect(x.b.core.gate.open()).toHaveLength(0);
  expect(count(x)).toBe(1);
});

test("执行机补验前能按原编号查看实际改动，断开后不改查本机", async () => {
  const x = await open({ far: true });
  await x.ask();
  await x.accept();
  const look = x.b.core.actions.get("look_code")!;
  const read = async () => look.run({ job: "J1" }, "", undefined, x.b.core.journal.log({}));
  expect((await read()).text).toContain("+第八行，单位是秒");
  await x.disconnect();
  await x.until(() => expect(x.nodes.ready(FAR)).toBe(false));
  expect((await read()).text).toContain("没连着");
});

test("登记回执不算成果，交付后日报仍能识别原项目", async () => {
  const x = await open();
  await x.ask("合并首页");
  await x.accept();
  const now = x.b.clock.now();
  const finished = facts(x.b.core, undefined, now - 60000, now + 1);
  expect(finished.filter(row => row.key === "job:1").map(one => one.project)).toEqual(["~/repo"]);
});

test("还在重查发布条件时叫停，回来以后不能开工", async () => {
  const x = await open({ trigger: "unknown" }), todo = x.b.todo(true, "首页发 DEV");
  const args = { project: "~/repo", then: "deploy" };
  await ask(x, todo, "合并首页发布", args);
  await x.stopped();
  x.register("manual");
  const read = x.nodes.changeHandover;
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  Object.assign(x.nodes, { changeHandover: async (...args: Parameters<typeof read>) => {
    waiting = true;
    await pause;
    return read(...args);
  } });
  const turn = await x.b.turn("owner", "继续发布", { todo });
  x.b.core.gate.request("job_code", { ...args, task: "继续合并并发 DEV" }, turn);
  x.b.end();
  const work = x.b.pass(6);
  try {
    await x.until(() => expect(waiting).toBe(true));
    x.b.core.gate.cancel(2, "先停下");
  } finally { release(); await work; }
  expect(count(x)).toBe(1);
  expect(x.asks).toHaveLength(0);
  expect(x.b.state(2)).toBe("failed");
});

test("查派单结果要报实际卡点，不把登记成功说成任务做成了", async () => {
  const x = await open({ trigger: "unknown" });
  await x.ask("合并并发布", { then: "deploy" });
  await x.stopped();
  await x.b.turn("owner", "做完了吗");
  const tool = buildTools(x.b.core).find(t => t.name === "check_action")!;
  const got = await tool.execute("", { id: "A1" } as never, undefined, undefined, undefined as never);
  const reply = (got.content[0] as { text: string }).text;
  expect(reply).toContain("J1");
  expect(reply).toContain("上线方式");
  expect(reply).not.toContain("做成了");
  expect(x.b.core.gate.describe(x.b.core.gate.row(1))).not.toContain("做成了");
  expect(x.asks).toHaveLength(0);
});
