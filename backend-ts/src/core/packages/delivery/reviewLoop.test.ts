import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Mail } from "../../inbox.ts";
import { openShop, type Shop } from "./shopFixture.ts";

let x: Shop;
afterEach(async () => { await x?.close(); });
const record = (input: string, kind = "defect", cause = "单位丢失") => ({
  requirementId: "r1", cause, input, kind, expected: "保留秒数", actual: kind === "pass" ? "保留秒数" : "丢弃秒数", evidence: "export.txt:1",
});
const constraint = "只改导出，不要改共享接口";
const topic = "核实导出结果。";
const task = topic + "核对原目标".repeat(30) + constraint + "。验收：保留秒数";
async function start(options: { far?: boolean; unchanged?: boolean } = {}) {
  const reviews: { prompt: string; thread?: string; path?: string; material?: string; mode?: number }[] = [];
  x = await openShop({ far: options.far, readOnly: true, review(job) {
    const path = /「([^「」\n]+\/review\.txt)」/.exec(job.prompt)?.[1];
    reviews.push({ prompt: job.prompt, thread: job.thread, path,
      material: path && readFileSync(path, "utf8"), mode: path ? statSync(path).mode & 0o777 : undefined });
    job.step({ thread: "同一个评审", said: "核实正反例" });
  }, ai({ repo, n, ran }) {
    ran();
    if (options.unchanged && n > 1) return "提交：" + repo.head();
    repo.append("export.txt", n + "\n");
    return "提交：" + repo.commit("导出", "export.txt");
  } });
  await x.ask(task);
  await x.done();
  return reviews;
}
function check(fail = false, cases?: unknown[], review?: string) {
  const v = x.now()!;
  return x.changes().check({ deliveryId: v.deliveryId, rev: v.rev, candidateId: v.candidateId, attemptId: v.attemptId,
    ...(cases && { cases }), ...(review && { review }), items: [{ requirementId: "r1", verdict: fail ? "fail" : "pass",
      reason: fail ? "时间单位仍不对" : "核实秒数", refs: v.evidence.map(e => e.id) }] }, v.attemptId);
}
async function decide(decision: string, reason: string, cases?: unknown[]) {
  await x.until(() => expect(x.now()?.verdict?.awaitingReview).toBe(true));
  const v = x.now()!, { core } = x.b;
  const mail = core.store.get<Mail>("select * from inbox where key=?", "change-review:" + v.attemptId + ":" + v.verdict!.reviewId)!;
  const turn = await x.b.turn("result", mail.body);
  turn.mails = [mail];
  try { return x.changes().decideReview({ decision, reason, ...(cases && { cases }) }, turn); }
  finally { x.b.end(); }
}

for (const deep of [false, true]) test(`R22 有进展可连续修五轮，${deep ? "原评审续验" : "逐项验收"}，中途不打扰主人`, async () => {
  const reviews = await start();
  const cases = Array.from({ length: 5 }, (_, i) => record("样例" + i, "defect", "单位规则" + i));
  for (let n = 0; n < 5; n++) {
    const current = cases.map((c, i) => i < n ? record(c.input, "pass", c.cause) : c);
    if (deep) {
      check(false, undefined, "deep");
      await decide("repair", "按原目标纠正单位规则", current);
    } else check(true, current);
    await x.done();
    expect(x.asks.at(-1)).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
  }
  check(false, cases.map(c => record(c.input, "pass", c.cause)), deep ? "deep" : "skip");
  if (deep) await decide("accept", "每种单位已通过");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  expect(x.asks).toHaveLength(6);
  expect(reviews.map(r => r.thread)).toEqual(deep ? [undefined, ...Array(5).fill("同一个评审")] : []);
  expect(x.b.core.gate.open()).toHaveLength(0);
  expect(x.b.core.store.all("select * from conversation where how='proactive'")).toHaveLength(0);
  expect(x.b.core.store.all("select * from inbox where key like 'change-result:%'")).toHaveLength(1);
}, 30000);

test("R24/R52 独立评审改措辞、改提交，重启也不重置连续无进展的预算", async () => {
  await start();
  for (const reason of ["请补上单位", "秒数后面增加单位", "缺失的单位仍然没有添加"]) {
    check(false, undefined, "deep");
    await decide("repair", reason);
    if (x.asks.length < 3) await x.done();
    if (x.asks.length === 2) await x.b.reboot();
  }
  expect(x.now()?.phase).toBe("blocked");
  expect(x.now()?.reason).toMatch(/两次.*根因/);
  expect(x.asks).toHaveLength(3);
  expect(x.b.core.gate.open()).toHaveLength(0);
}, 20000);

test("R51 同根因只派一轮，旁支建议不派，已过的相反输入再次失败就停下诊断", async () => {
  await start();
  check(true, [record("A"), record("A2"), record("B", "pass"), record("无关优化", "suggestion"), record("旧版错误", "history")]);
  await x.done();
  expect(x.asks).toHaveLength(2);
  for (const key of ["A2", "B"]) expect(x.asks[1].prompt).toContain(key);
  expect(x.asks[1].prompt).not.toMatch(/无关优化|旧版错误/);
  check(true, [record("A", "pass"), record("A2", "pass"), record("B", "regression")]);
  expect(x.now()).toMatchObject({ phase: "blocked", reason: expect.stringMatching(/回归|再次失败/) });
  expect(x.asks).toHaveLength(2);
}, 15000);

test("R52 完全相同的输入要求相反结论，立即转交核实接口", async () => {
  await start();
  check(true, [record("1"), { ...record("1"), expected: "不许保留秒数" }]);
  expect(x.now()).toMatchObject({ phase: "blocked", reason: expect.stringContaining("接口") });
  expect(x.asks).toHaveLength(1);
});

test("R50 隔离评审拿到完整脱敏只读档案，续验可读同版目标和新旧提交，回执后清理", async () => {
  const reviews = await start({ far: true });
  check(false, undefined, "deep");
  await decide("repair", "补单位");
  await x.done();
  check();
  await decide("accept", "已经补好");
  expect(reviews).toHaveLength(2);
  for (const r of reviews) {
    expect(r.prompt).not.toMatch(/SKILL|JSON|不要改共享接口/);
    expect(r.material).toContain(constraint);
    expect(r.material).toContain(x.first);
    expect(r.mode).toBe(0o400);
    expect(existsSync(r.path!)).toBe(false);
  }
  expect(reviews[1].material).toContain(x.repo.head());
  expect(reviews[1].thread).toBe("同一个评审");
}, 20000);

test("R35 普通验收返工拿旧提交冒充新结果，不交原评审", async () => {
  const reviews = await start({ unchanged: true });
  check(false, undefined, "deep");
  await decide("repair", "补单位");
  await x.until(() => expect(["blocked", "checking"]).toContain(x.now()?.phase ?? ""));
  expect(x.now()?.phase).toBe("blocked");
  expect(reviews).toHaveLength(1);
}, 15000);

test("R51 尚待核实的意见先问原评审，历史问题和建议不能诱发补做", async () => {
  const reviews = await start();
  check(false, undefined, "deep");
  await decide("repair", "不确定是否触发", [record("空值", "uncertain")]);
  expect(x.now()?.phase).toBe("reviewing");
  await decide("accept", "查实是历史问题", [record("空值", "history"), record("改界面", "suggestion")]);
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  expect(reviews[1].thread).toBe("同一个评审");
  expect(x.asks).toHaveLength(1);
}, 15000);

test("R51 引用不存在的验收项不能派作者，已确认的回归不能直接通过", async () => {
  await start();
  expect(() => check(true, [{ ...record("A"), requirementId: "r9" }])).toThrow();
  check(false, undefined, "deep");
  await expect(decide("accept", "忽略回归", [record("A", "regression")])).rejects.toThrow();
  expect(x.now()?.verdict?.awaitingReview).toBe(true);
  expect(x.asks).toHaveLength(1);
}, 15000);

test("R51 上轮两种情况有一个没复跑，不能直接说都修完了", async () => {
  await start();
  check(true, [record("A"), record("B")]);
  await x.done();
  expect(() => check(false, [record("A", "pass")])).toThrow(/样例|复跑/);
  expect(x.now()?.phase).toBe("checking");
}, 10000);

test("R51 上次阻断改标历史或虚报通过，不能替代本版通过的证据", async () => {
  await start();
  check(true, [record("abc")]);
  await x.done();
  for (const kind of ["history", "pass"]) {
    expect(() => check(false, [{ ...record("abc"), kind, evidence: "无新版复跑证据" }])).toThrow(/样例|复跑|证据|实测/);
    expect(x.now()?.phase).toBe("checking");
  }
  const v = x.now()!;
  expect(() => x.changes().check({ deliveryId: v.deliveryId, rev: v.rev, candidateId: v.candidateId,
    attemptId: v.attemptId, cases: [record("abc", "pass")],
    items: [{ requirementId: "r1", verdict: "pass", reason: "口头保证" }] }, v.attemptId)).toThrow(/证据|复跑/);
  check(false, [record("abc", "pass")]);
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
});

test("R51 独立评审不可用历史标签代替复跑，拒绝后仍能复核本版", async () => {
  await start();
  check(false, undefined, "deep");
  await decide("repair", "遗漏单位", [record("abc")]);
  await x.done();
  check();
  await expect(decide("accept", "是原有问题", [record("abc", "history")])).rejects.toThrow(/样例|复跑/);
  await decide("accept", "已核实本版", [record("abc", "pass")]);
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
});

test("R23 限定首轮只补主人点名的缺陷，下一轮新增问题仍拦住", async () => {
  x = await openShop({ ai({ repo, n, ran }) {
    ran();
    repo.append("export.txt", n + "\n");
    return "提交：" + repo.commit("导出", "export.txt");
  } });
  await x.ask("只修这个单位丢失，其他先别动。验收：保留秒数");
  await x.done();
  check(true, [record("abc")]);
  await x.done();
  expect(x.asks.at(-1)?.prompt).toContain("只修这个单位丢失");
  check(true, [record("abc", "pass"), record("新增", "defect", "独立新问题")]);
  expect(x.now()).toMatchObject({ phase: "blocked", verdict: { diagnosis: { next: "scope" } } });
  expect(x.asks).toHaveLength(2);
});

test("R24 缺少逐例复跑材料时要求补证，不把缺材料算作两轮无进展", async () => {
  await start();
  for (let i = 0; i < 3; i++) {
    check(true);
    if (i < 2) await x.done();
  }
  expect(x.now()).toMatchObject({ phase: "blocked", verdict: { diagnosis: { next: "diagnose", stalled: 0, remaining: 10 } } });
  expect(x.now()?.reason).toMatch(/反例|样例/);
  expect(x.asks).toHaveLength(3);
});
