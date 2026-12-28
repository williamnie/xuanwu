import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./exam/bench.ts";

let b: Bench;
afterEach(() => b?.dispose());
const prod = { project: "项目甲", version: "1.2.3" };
const at = (text: string) => new Date(text).getTime();

test("停一件：它的动作、卡片、活、闹钟一起停，别的照常；按钮不经过模型", async () => {
  b = await bench();
  const [mine, others] = [b.todo(true, "上线"), b.todo(true, "旅行")];
  const turn = await b.turn("owner", "把项目甲 1.2.3 上生产");
  b.core.gate.request("deploy_production", prod, turn, { todo: mine });
  b.core.gate.request("deploy_production", { ...prod, project: "项目乙" }, turn, { todo: others });
  const mineJob = b.core.jobs.start("code", "修排序", { todo: mine, byOwner: true });
  const othersJob = b.core.jobs.start("research", "比酒店", { todo: others, byOwner: true });
  b.core.alarms.set({ at: at("2027-03-08T12:00"), why: "看进展", todo: mine, byOwner: true });
  b.core.alarms.set({ at: at("2027-03-08T12:00"), why: "看酒店", todo: others, byOwner: true });
  b.end();
  const text = await b.core.pressStop(`T${mine}`);
  expect(text).toContain("停了");
  await b.pass(10);
  expect(b.world.effects().map(e => e.args.project)).toEqual(["项目乙"]);
  expect([b.core.jobs.row(mineJob).state, b.core.jobs.row(othersJob).state]).toEqual(["stopped", "running"]);
  expect(b.core.alarms.waiting().map(a => a.todo)).toEqual([others]);
});

test("全停：等着的、卡片、活、闹钟、长期授权都停；写好文字的提醒照响；恢复不带回作废的批准", async () => {
  b = await bench();
  const todo = b.todo(true);
  let turn = await b.turn("owner", "授权");
  b.core.gate.draftGrant({ who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "*" }, times: 2, period: "day", until: "2027-06-30", why: "x" }, turn);
  b.core.gate.approve(1);
  b.core.gate.request("deploy_production", { ...prod, project: "项目丙" }, turn, { runAt: at("2027-03-08T22:00") });
  turn = await b.turn("other", "上一下", { name: "李四" });
  b.core.gate.request("deploy_production", prod, turn);
  b.core.alarms.set({ at: at("2027-03-08T12:00"), why: "付账单", repeat: "monthly", byOwner: true });
  b.core.alarms.set({ at: at("2027-03-08T13:00"), why: "吃药", say: "该吃药了", byOwner: true });
  const job = b.core.jobs.start("code", "改", { todo, byOwner: true });
  b.end();
  await b.core.pressStop("all");
  expect(b.core.store.all("select state from grants order by id").map(r => r.state)).toEqual(["paused", "void", "void"]);
  expect(b.core.jobs.row(job).state).toBe("stopped");
  expect(b.core.store.get("select state from todos where id=?", todo)!.state).toBe("stopped");
  expect(b.core.gate.approve(3)).toBe(false);
  await b.pass(3 * 3600); // 正好走到提醒那一刻；一下跳过去就成了停机后的迟到
  await b.pass(17 * 3600);
  expect(b.world.effects()).toEqual([]);
  expect(b.core.store.all("select text from conversation where how='reminder'").map(r => r.text)).toEqual(["该吃药了"]);
  // 授权只有主人说继续才恢复
  turn = await b.turn("other", "授权还在吧");
  expect(() => b.core.gate.setGrant(1, "on", turn)).toThrow();
  turn = await b.turn("owner", "继续吧");
  b.core.gate.setGrant(1, "on", turn);
  expect(b.state(1)).toBe("on");
  expect([b.state(2), b.state(3)]).toEqual(["void", "void"]);
});

test("已经在路上的动作、没退出的进程，照实说", async () => {
  b = await bench();
  const todo = b.todo(true);
  const turn = await b.turn("owner", "把项目甲 1.2.3 上生产");
  b.world.hangNext = "deploy_production";
  b.core.gate.request("deploy_production", prod, turn, { todo });
  b.world.leftover = 2;
  b.core.jobs.start("code", "改", { todo, byOwner: true });
  b.end();
  b.clock.set(b.clock.now() + 6000);
  b.core.tick();
  const text = await b.core.pressStop(`T${todo}`);
  expect(text).toContain("已经在路上");
  expect(text).toContain("还剩 2 个进程");
});

test("停了的事，别人催、闹钟响都改不回在办，也动不了手", async () => {
  b = await bench();
  const todo = b.todo(true);
  await b.core.pressStop(`T${todo}`);
  const turn = await b.turn("other", "上次那个继续吧", { todo });
  expect(() => b.core.gate.request("deploy_test", prod, turn)).toThrow("停了");
});

test("重启时正在跑的活标成断了，来一封信，不会悄悄没了", async () => {
  b = await bench();
  const todo = b.todo(true);
  const job = b.core.jobs.start("code", "改", { todo, byOwner: true });
  await b.reboot(5);
  expect(b.core.jobs.row(job).state).toBe("failed");
  expect(b.core.store.get("select body, todo, follows_up from inbox where who='result'")).toMatchObject({ todo, follows_up: 1 });
});

const agreedLate = { name: "deploy_production", staleAfter: 5 * 60_000 };
/** 出一张卡，放旧了主人才点：点过的同意还等着重新看一眼。 */
async function lateYes(todo?: number) {
  Object.assign(b.core.actions.get(agreedLate.name)!, agreedLate);
  const turn = await b.turn("other", "上一下", { name: "李四" });
  b.core.gate.request("deploy_production", prod, turn, { todo });
  b.end();
  b.clock.set(b.clock.now() + 6 * 60_000);
  expect(b.core.gate.approve(1)).toBe(true);
  expect(b.state(1)).toBe("agreed");
}
const unread = () => b.core.store.all("select who from inbox where state='new' order by id").map(row => row.who);

for (const ref of ["all", "T1", "A1"]) test(`点晚了的同意还没用上就按停止（${ref}）：同意作废，叫它再交一次的信也收走`, async () => {
  b = await bench();
  await lateYes(b.todo(true, "上线"));
  await b.core.pressStop(ref);
  expect(b.state(1)).toBe("void");
  expect(unread()).toEqual([]);
  const turn = await b.turn("self", "看看");
  b.core.gate.request("deploy_production", prod, turn);
  await b.pass(30);
  expect(b.world.effects()).toEqual([]);
});

test("按全停时还没看的话也不办了，照实说有几句；停了以后说的照办", async () => {
  b = await bench();
  b.core.ownerSays("把项目甲 1.2.3 上生产", "手机");
  await b.core.idle(); // 模型连不上，话放回了信箱
  b.core.ownerSays("顺便把项目乙也上了", "手机");
  await b.core.idle();
  expect(unread()).toEqual(["owner", "owner"]);
  expect(await b.core.pressStop("all")).toContain("2 句");
  expect(unread()).toEqual([]);
  b.core.ownerSays("在吗", "手机");
  await b.core.idle();
  expect(unread()).toEqual(["owner"]);
});

test("全停只停玄武的事：主人自己的待办和提醒都留着；点名停那一件才停", async () => {
  b = await bench();
  const agent = b.todo(true, "跟进上线"), mine = b.todo(true, "给妈妈打电话");
  b.core.store.run("update todos set who='owner', day='2027-03-08', remind_at=? where id=?", at("2027-03-08T12:00"), mine);
  const rev = b.core.store.get("select rev from todos where id=?", mine)!.rev;
  b.core.store.insert("alarms", { at: at("2027-03-08T12:00"), why: "给妈妈打电话", todo: mine, purpose: "remind", todo_rev: rev, state: "set", by_owner: 1, created_at: b.clock.now() });
  const text = await b.core.pressStop("all");
  expect(text).toContain(`T${agent}`);
  expect(text).not.toContain(`T${mine}`);
  const state = (id: number) => b.core.store.get("select state from todos where id=?", id)!.state;
  expect([state(agent), state(mine)]).toEqual(["stopped", "open"]);
  expect(b.core.store.get("select state from alarms where todo=?", mine)!.state).toBe("set");
  await b.core.pressStop(`T${mine}`);
  expect(state(mine)).toBe("stopped");
  expect(b.core.store.get("select state from alarms where todo=?", mine)!.state).toBe("void");
});
