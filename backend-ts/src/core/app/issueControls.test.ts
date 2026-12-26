import { afterEach, expect, test } from "bun:test";
import { FakeClock } from "../clock.ts";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import type { Turn } from "../turn.ts";

afterEach(closeWeb);

// 真的门、配对、关口和插件。时间只在 pass 时走，执行器只记派出了几次。
async function setup(then?: "push" | "deploy", stop: () => Promise<number | string> = async () => 0) {
  const { post, state } = await openWeb();
  const { core } = lab!;
  const clock = new FakeClock(core.clock.now());
  core.clock.now = () => clock.now();
  const pass = async (ms: number) => {
    clock.set(clock.now() + ms);
    core.tick();
    await Promise.all(core.gate.inflight);
  };
  const starts: string[] = [];
  const worker = core.jobs.workers.get("code")!;
  worker.start = job => { starts.push(job.id); return { stop }; };
  const pack = core.packages.find(p => p.id === "issues")!;
  pack.outside!({ act: "create", issues: [{ title: "排序", body: "验收标准：结果有序", project: "~/甲", then: then ?? null }] }, "本机");
  async function pair(name: string) {
    const uri = new URL((await (await post("pair", { name })).json()).uri);
    const port = new URL(uri.searchParams.get("hub")!).port;
    const ask = (path: string, body?: object) => fetch(`http://127.0.0.1:${port}/api/app/${path}`, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${uri.searchParams.get("token")}`, "content-type": "application/json" },
    });
    const detail = async () => (await ask("issues/1")).json();
    const move = async (to: string) => ask("issues/1/move", { to, version: (await detail()).version });
    const card = async (id = "A1") => (await (await ask("feed")).json()).items.find((i: { id: string }) => i.id === id)?.card;
    const show = async (version?: string, id = "A1") => ask(`cards/${id}/shown`, { expected_updated_at: version ?? (await card(id))?.updated_at });
    return { move, detail, card, show };
  }
  const release = () => {
    const turn: Turn = { id: core.journal.newTurn("继续"), from: "owner", name: "主人", channel: "网页", hand: "网页", mails: [], did: [], startedAt: clock.now(), tools: 0, followsUp: false };
    core.gate.release(1, turn);
  };
  const phone = await pair("随身手机"), other = await pair("另一台");
  return { core, clock, pass, starts, phone, other, release, post, pair, state };
}

for (const then of ["push", "deploy"] as const) test(`${then}：提前报看见、网页和另一台报看见都不算，放行也要等原设备看足五秒`, async () => {
  const { core, starts, pass, phone, other, post, release } = await setup(then);
  await phone.show("2026-01-01T00:00:00.000Z");
  expect((await phone.move("queued")).status).toBe(200);
  expect(core.gate.row(1).shown_at).toBeNull();
  const first = await phone.card();
  core.gate.ownerSpoke();
  await phone.show();
  release();
  await phone.show(first.updated_at);
  await post("shown", { refs: ["A1"] });
  await other.show();
  await pass(6000);
  expect(starts).toEqual([]);
  expect(core.gate.row(1).due_at).toBeNull();
  await phone.show();
  await pass(4999);
  expect(starts).toEqual([]);
  await pass(1);
  expect(starts).toEqual(["J1"]);
});

test("数了一半暂停，放行时原设备已经离开，不能沿用刚才的看见", async () => {
  const { core, starts, pass, phone, release } = await setup("deploy");
  await phone.move("queued");
  await phone.show();
  await pass(3000);
  core.gate.ownerSpoke();
  release();
  await pass(9000);
  expect(starts).toEqual([]);
  await phone.show();
  await pass(5000);
  expect(starts).toEqual(["J1"]);
});

for (const shown of [false, true]) test(`撤配使旧倒数失效，同名重配也接不过去（已露面=${shown}）`, async () => {
  const { phone, post, state, pair, pass, starts } = await setup("push");
  await phone.move("queued");
  if (shown) await phone.show();
  await post("unpair", { id: (await state()).devices.find(d => d.name === "随身手机")!.id });
  const replacement = await pair("随身手机");
  await replacement.show();
  await pass(6000);
  expect(starts).toEqual([]);
  expect(await replacement.card()).toBeUndefined();
  expect((await replacement.move("queued")).status).toBe(200);
});

test("同一毫秒内取消再退回待定，之前排队的倒数失效，新请求仍能排队", async () => {
  const { phone, pass, starts } = await setup("deploy");
  const original = await phone.detail();
  await phone.move("queued");
  await phone.show();
  await phone.move("cancelled");
  await phone.move("triage");
  await pass(6000);
  expect(starts).toEqual([]);
  expect((await phone.detail()).version).not.toBe(original.version);
  expect((await phone.move("queued")).status).toBe(200);
});

test("从等你退回待定后，早先手机点的排队不能再开工", async () => {
  const { phone, post, pass, starts } = await setup("push");
  await post("page", { id: "issues", act: "move", issues: [1], to: "needs_user" });
  await phone.move("queued");
  const card = (await phone.detail()).issue;
  expect(card.status).toBe("needs_user");
  await phone.show(undefined, "A2");
  await phone.move("triage");
  await pass(6000);
  expect(starts).toEqual([]);
});

for (const [why, stop] of [
  ["断线", async () => "远端没连着，可能还在跑"],
  ["还有进程", async () => 1],
  ["执行器没回话", async () => { throw new Error("lost"); }],
] as const) test(`手机停活遇到${why}，当场和重新打开看板都写明未确认停下`, async () => {
  const { phone, starts } = await setup(undefined, stop);
  await phone.move("queued");
  expect(starts).toEqual(["J1"]);
  const response = await phone.move(why === "断线" ? "cancelled" : "triage");
  expect(response.status).toBe(409);
  expect((await response.json()).message).toContain("未确认停下");
  expect((await phone.detail()).issue.note).toContain("未确认停下");
});

test("主人在手机上重新派做完要推送的活，也要重新看倒数；自动补漏的规则不变", async () => {
  const { core, starts, phone, pass } = await setup("push");
  let finish!: () => void;
  core.jobs.workers.get("code")!.start = job => {
    starts.push(job.id);
    finish = () => job.finish(true, "测试已过");
    return { stop: async () => 0 };
  };
  await phone.move("queued");
  await phone.show();
  await pass(5000);
  finish();
  expect((await phone.move("queued")).status).toBe(200);
  await pass(6000);
  expect(starts).toEqual(["J1"]);
  await phone.show(undefined, "A2");
  await pass(5000);
  expect(starts).toEqual(["J1", "J2"]);
});

test("有一模一样的条件计划时，手机点排队不借计划绕过倒数", async () => {
  const { core, clock, phone, starts, pass } = await setup("deploy");
  const turn: Turn = { id: core.journal.newTurn("等通知"), from: "owner", name: "主人", channel: "网页", hand: "网页", mails: [], did: [], startedAt: clock.now(), tools: 0, followsUp: false };
  core.gate.request("move_issue", { issues: [1], to: "queued" }, turn, { condition: "等通知" });
  expect((await phone.move("queued")).status).toBe(200);
  expect(core.gate.row(1).state).toBe("void");
  await pass(6000);
  expect(starts).toEqual([]);
  await phone.show(undefined, "A2");
  await pass(5000);
  expect(starts).toEqual(["J1"]);
});
