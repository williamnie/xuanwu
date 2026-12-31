import { expect, test } from "bun:test";
import { feedOf } from "../app/feed.ts";
import { businessHeld, businessStatus } from "../stop.ts";
import { finalChain, type Chain } from "./finalChain.ts";

async function start(x: Chain) {
  await x.request();
  const { core } = x.b;
  expect(core.store.all("select actor_key from source_events where native_id='e1'")).toEqual([{ actor_key: "P1" }]);
  expect(core.store.all("select name from inbox where who='other'")).toEqual([{ name: "孟浩" }]);
  expect(core.store.all("select state,action from grants")).toEqual([{ state: "card", action: "job_code" }]);
  expect(x.notices()).toEqual([x.approval]);
  expect(core.store.all("select state from matters")).toEqual([{ state: "open" }]);
  expect(core.store.all("select progress from matter_obligations")).toEqual([{ progress: "pending" }]);
  expect(x.shop.asks).toHaveLength(0);
  expect(x.remote()).toBe(x.shop.first);
  expect(x.board()).toEqual([]);
  expect(x.sent).toEqual([]);
  expect(x.approve(1)).toBe(true);
  expect(x.approve(1)).toBe(false);
  await x.b.pass(6);
}

function quiet(x: Chain) {
  expect(x.errors).toEqual([]);
  expect(x.b.core.store.all("select id from todos where next_kind='ask_owner'")).toEqual([]);
  // 确认代发后的渠道回执单独计数。不得夹带其他主动播报。
  expect(x.b.core.store.all("select text from conversation where how='system'"))
    .toEqual(x.sent.map(() => ({ text: expect.stringMatching(/^做成了.*发给孟浩/) })));
  expect(x.b.world.effects()).toEqual([]);
}

for (const path of ["确认回信", "跨会话亲自通知", "离线期间亲自通知"]) test(`R56 孟浩 A 合入 app-dev，核实 DEV 后${path}，重启不重复代发`, async () => {
  const owner = path !== "确认回信";
  const x = await finalChain("deploy");
  try {
    await start(x);
    await x.finish();
    const { core } = x.b, head = x.shop.repo.head();
    expect(x.board()).toMatchObject([{ id: 1, job: "J1", status: "done" }]);
    expect(x.shop.asks).toHaveLength(1);
    expect(x.remote()).toBe(head);
    expect(x.shop.repo.git("rev-parse", "HEAD^2")).toBe(x.a);
    expect(x.ci).toEqual([head]);
    expect(x.reads).toEqual([head]);
    expect(x.shop.now()).toMatchObject({ phase: "delivered", verdict: { live: true, releaseEnvironment: "dev" } });
    expect(core.store.all("select key from inbox where key like 'change-result:%' and state='done'")).toHaveLength(1);
    expect(x.notices()).toEqual([x.approval, x.result]);
    expect(x.cards()).toEqual([{ action: "job_code", state: "done" }, { action: "dingtalk_send", state: "card" }]);
    expect(JSON.parse(core.gate.row(2).args)).toEqual({ chat: "单聊1", text: x.reply });
    expect(x.sent).toEqual([]);
    expect(core.store.all("select state from matter_outbox where purpose='draft'")).toEqual([{ state: "awaiting" }]);
    expect(core.store.all("select progress from matter_obligations")).toEqual([{ progress: "delivered" }]);
    expect(core.store.all("select state from matters")).toEqual([{ state: "open" }]);
    const linked = core.store.all("select entity_type from matter_links where role='owner'").map(r => r.entity_type);
    for (const kind of ["inbox", "turn", "todo", "grant", "job", "issue", "attempt", "delivery", "session"]) expect(linked).toContain(kind);
    if (owner) {
      if (path === "离线期间亲自通知") {
        x.offlineReply();
        await x.reboot();
      } else await x.ownerReplies();
      expect(x.b.core.store.all("select recipient_key,chat_key from source_events where native_id='e3' and origin='owner'"))
        .toEqual([{ recipient_key: "P1", chat_key: path === "离线期间亲自通知" ? "C1" : "C2" }]);
      expect(x.b.core.gate.row(2).state).toBe("void");
      expect(x.b.core.gate.approve(2)).toBe(false);
      expect(x.b.core.store.all("select state from matter_outbox where purpose='draft'")).toEqual([{ state: "stale" }]);
    } else {
      expect(x.approve(2)).toBe(true);
      expect(x.approve(2)).toBe(false);
    }
    await x.b.pass(6);
    await x.reboot();
    await x.request();
    expect(x.approve(2)).toBe(false);
    await x.b.pass(60);
    expect(x.sent).toEqual(owner ? [] : [{ chat: "C1", to: "P1", text: x.reply }]);
    expect(x.b.core.store.all("select id from source_events where kind='receipt'")).toHaveLength(owner ? 0 : 1);
    expect(x.b.core.store.all("select progress from matter_obligations")).toEqual([{ progress: "notified" }]);
    expect(x.b.core.store.all("select state from matters")).toEqual([{ state: "closed" }]);
    expect(x.b.core.store.all("select grant_id from matter_sends")).toEqual([{ grant_id: 2 }]);
    expect(x.b.core.store.all("select id from journal where action=2 and kind='start'")).toHaveLength(owner ? 0 : 1);
    expect(x.board()).toMatchObject([{ id: 1, job: "J1", status: "done" }]);
    expect(x.shop.asks).toHaveLength(1);
    expect(x.ci).toEqual([head]);
    expect(x.cards()).toHaveLength(2);
    expect(x.notices()).toEqual([x.approval, x.result]);
    quiet(x);
    x.report(path + "后重启");
  } finally { await x.close(); }
}, 30_000);

test("R56 孟浩先要求本地改横幅，原作者修复、原评审补验，同一张卡只报一次结果，不自行发布", async () => {
  const x = await finalChain("repair");
  try {
    await start(x);
    await x.finish();
    expect(x.shop.asks).toHaveLength(2);
    expect(x.shop.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
    expect(x.shop.asks[1].prompt).toContain("窄屏");
    expect(x.reviews).toHaveLength(2);
    expect(x.reviews[0].thread).toBeUndefined();
    expect(x.reviews[1]).toMatchObject({ thread: "review-P1", requireExistingSession: true });
    for (const sha of [x.shop.repo.git("rev-parse", "HEAD^"), x.shop.repo.head()]) expect(x.reviews[1].prompt).toContain(sha);
    expect(x.shop.repo.read("banner.txt")).toContain("窄屏");
    // J2 和 J4 是两次独立评审，作者交付从 J1 续到 J3。
    expect(x.b.core.store.all("select job_id,phase from deliveries where kind='review' order by job_id"))
      .toEqual([{ job_id: 2, phase: "done" }, { job_id: 4, phase: "done" }]);
    expect(x.b.core.store.all("select job_ref from delivery_attempts where delivery_id=? order by rowid", x.shop.now()!.deliveryId))
      .toEqual([{ job_ref: "J1" }, { job_ref: "J3" }]);
    expect(x.board()).toMatchObject([{ id: 1, job: "J3", status: "done" }]);
    expect(x.notices()).toEqual([x.approval, x.result]);
    expect(x.cards().map(r => r.action)).toEqual(["job_code", "dingtalk_send"]);
    expect(x.sent).toEqual([]);
    expect(x.ci).toEqual([]);
    expect(x.remote()).toBe(x.shop.first);
    quiet(x);
    x.report("本地补做与补验");
  } finally { await x.close(); }
}, 30_000);

test("R56 孟浩的 DEV 执行中，摘要九分钟没有首段，主人能查到原卡进度并叫停，未送达要明说", async () => {
  const x = await finalChain("pause");
  try {
    await start(x);
    await x.hang();
    const { core, clock } = x.b;
    expect(x.board()).toMatchObject([{ id: 1, job: "J1", status: "doing" }]);
    expect(x.shop.now()?.phase).toBe("editing");
    expect(x.summaries).toHaveLength(1);
    clock.set(clock.now() + 9 * 60_000);
    const calls = x.calls(), queryAt = performance.now();
    core.ownerSays("#1 进度怎么样？", "手机");
    const reply = x.lastReply();
    const saved = performance.now() - queryAt;
    expect(reply).toMatch(/^#1 .*还没交回/);
    expect(saved).toBeLessThan(1_000);
    expect(x.calls()).toBe(calls);
    expect(feedOf(core, 0).items.some(r => r.type === "message" && r.role === "xuanwu" && r.text === reply)).toBe(true);
    expect(core.loop.contextStatus().state).toBe("preparing");
    const stop = performance.now();
    core.ownerSays("先别部署，暂停 J1", "手机");
    await core.idle();
    const held = performance.now() - stop;
    expect(businessHeld(core, 1)).toBe(true);
    expect(businessStatus(core, 1)).toMatch(/未送达.*仍可能/);
    expect(x.lastReply()).toMatch(/未送达.*仍可能/);
    expect(x.summaries).toHaveLength(1);
    x.release();
    await x.finish();
    expect(x.shop.now()).toMatchObject({ phase: "blocked", reason: expect.stringContaining("暂停") });
    await x.reboot();
    expect(businessHeld(x.b.core, 1)).toBe(true);
    expect(x.shop.asks).toHaveLength(1);
    expect(x.ci).toEqual([]);
    expect(x.remote()).toBe(x.shop.first);
    expect(x.sent).toEqual([]);
    expect(x.cards()).toHaveLength(1);
    expect(x.notices()).toEqual([x.approval]);
    expect(x.b.core.issueReports.deferred(1)).toBe(true);
    expect(x.b.core.store.all("select id from inbox where who='owner' and body in (?,?) and state='done' and read_at is not null",
      "#1 进度怎么样？", "先别部署，暂停 J1")).toHaveLength(2);
    quiet(x);
    x.report("慢摘要中查进度和暂停", { saved, held });
  } finally { await x.close(); }
}, 30_000);
