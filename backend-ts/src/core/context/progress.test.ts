import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import type { CoreOptions } from "../core.ts";
import type { Package } from "../package.ts";
import type { Issue } from "../packages/issues/book.ts";
import { progressNumber } from "./progress.ts";

let b: Bench;
afterEach(() => b?.dispose());
const oid = "0f1c0909d9d1d7563320d899f369706dc0eebd89";
const never = (): never => { throw new Error("问进度不准派活"); };

/** 一张假卡和它的交付。看板一同步就报错。 */
async function board(phase: string, more: { review?: string | null; attempt?: object | null; job?: string; verdict?: object; issue?: Partial<Issue>; options?: Partial<CoreOptions>; language?: "en" } = {}) {
  const issue = { id: 49, rev: 1, status: "doing", title: "标题里写着已通过", note: "", waiting: "", job: "J7", act: "A1", deliveryId: "d7", deliveryVersion: 5, updated: 1, ...more.issue } as Issue;
  let synced = 0, peeked = 0;
  const pack = { id: "issues", actions: [], peekIssue: (id: number) => { peeked++; return id === 49 ? { ...issue } : undefined; }, reportIssue: () => { synced++; return undefined; }, subjectIssues: () => [] } as unknown as Package;
  b = await bench({ packages: [pack], language: more.language, changes: { changeTarget: never, inspectTarget: never, changeRemote: never, changeHandover: never }, ...more.options });
  const { store, clock } = b.core, at = clock.now(), link = { delivery_id: "d7", rev: 1, attempt_id: "t7", candidate_id: "c7" };
  const facts = { root: "/r", gitDir: "/r/.git", commonDir: "/r/.git", branch: "refs/heads/main", objectFormat: "sha1", head: oid };
  store.insert("jobs", { id: 7, kind: "code", task: "改", by_owner: 1, state: more.job ?? "done", result: "", started_at: at, ended_at: at });
  store.insert("deliveries", { ...link, job_id: 7, source_key: "change:issue:49:1", kind: "change", phase, version: 5, reason: null, created_at: at, updated_at: at,
    request_json: JSON.stringify({ original: "改", task: "改", source: "issue", limit: "commit", act: "A1", issue: { id: 49, rev: 1 }, target: { nodeId: "local", cwd: "/r" }, args: {}, from: { byOwner: true } }),
    outcome_json: JSON.stringify({ items: [], ...more.verdict }) });
  if (more.attempt !== null) store.insert("delivery_attempts", { ...link, job_ref: "J7", node_id: "local", state: "done", created_at: at, updated_at: at, baseline_json: JSON.stringify(facts), receipt_json: JSON.stringify({ ok: true, agent: "codex", thread: "x", said: "全部通过" }), ...more.attempt });
  // 评审自己也是一条交付，挂在这一版改动下面。
  if (more.review !== null) store.insert("deliveries", { delivery_id: "r1", rev: 1, version: 1, attempt_id: "rt1", job_id: 8, source_key: "change:c7", kind: "review", phase: more.review ?? "done", request_json: "{}", outcome_json: more.review && more.review !== "done" ? null : JSON.stringify({ text: "有个问题", findings: [], unchecked: [] }), created_at: at, updated_at: at });
  store.insert("delivery_candidates", { ...link, snapshot_json: JSON.stringify({ ...facts, paths: [], commits: [] }), created_at: at });
  const counts = () => ["jobs", "grants", "deliveries", "delivery_attempts", "todos", "alarms"].map(table => b.core.store.get(`select count(*) n from ${table}`)!.n);
  return { issue, counts, synced: () => synced, peeked: () => peeked, failures: () => b.core.options.brain.failures,
    said: () => b.core.store.all("select how, text from conversation where how!='owner' order by id"), state: () => b.core.store.get("select state from inbox order by id desc limit 1")?.state };
}
const awaiting = { verdict: { awaitingReview: true, reviewId: "r1" } };

test("R38 R39 只认整句都在问进度的", () => {
  for (const body of ["49 咋样了，我看在等待验收？", "#49怎么样了", "49 进度", "issue 49 做到哪一步了", "看下 49 好了吗", "49号现在什么情况啊？", "49 完成了没", "how's #49 going?", "What's the status of issue 49"]) expect([body, progressNumber(body)]).toEqual([body, 49]);
  for (const body of ["49", "再看看 46", "只读复核 46", "49 怎么样，先别部署", "都停了", "刚才那个怎么样了", "49 咋样了，顺便推上去", "49 和 50 咋样了", "49 咋样了？没问题就上线", "49 咋样了，我看可以放行了", "49 咋样了，我看完成就部署", "别管 49 了", "49 好了就发", "0 咋样了", "how's 49 going? ship it", "我问下 49 块钱怎么样"]) expect([body, progressNumber(body)]).toEqual([body, undefined]);
});

test("R38 模型连不上也当场答出真实阶段：一封信、一句答复，什么都没派", async () => {
  const x = await board("checking", awaiting), before = x.counts();
  b.core.ownerSays("49 咋样了，我看在等待验收？", "手机", "k1");
  // 还没让出执行权就已经答完。
  expect(x.said()).toEqual([{ how: "reply", text: expect.stringMatching(/^#49 作者已经交回，独立评审也有了意见.*等我判断.*还不算通过.*不用操作/) }]);
  expect(b.core.loop.busy).toBe(false);
  b.core.ownerSays("49 咋样了，我看在等待验收？", "手机", "k1");
  await b.core.idle();
  expect(x.said()).toHaveLength(1);
  expect(x.state()).toBe("done");
  expect([x.failures(), x.synced(), x.counts()]).toEqual([0, 0, before]);
  await b.reboot();
  expect(x.said()).toHaveLength(1);
});

test("R38 主脑正忙着想别的，问进度不打断它，也不放开、不按住正在数的", async () => {
  const x = await board("editing");
  const turn = await b.turn("other", "帮个忙");
  let spoke = 0;
  b.core.gate.ownerSpoke = () => { spoke++; };
  b.core.ownerSays("49 咋样了", "手机");
  expect(x.said().at(-1)!.text).toContain("作者正在做");
  expect([turn.void, b.core.loop.current, spoke]).toEqual([undefined, turn, 0]);
});

test("R38 各阶段照实说，没裁决的一律不说通过", async () => {
  for (const [phase, more, text] of [
    ["reviewing", { verdict: { reviewId: "r1" }, review: "running" }, "评审正在看"], ["checking", {}, "还没验收"], ["verifying", {}, "还没有结论"], ["accepted", {}, "等你决定"],
    ["blocked", {}, "没有通过"], ["stopped", {}, "已经叫停"], ["checking", { issue: { status: "queued", waiting: "等 #48 完成" } }, "等 #48 完成"],
  ] as const) {
    const x = await board(phase, more as never);
    b.core.ownerSays("49 咋样了", "手机");
    expect(x.said()[0].text).toContain(text);
    if (phase !== "accepted") expect(x.said()[0].text).not.toMatch(/(?<!没有)(?<!不算)通过/);
    b.dispose();
  }
  const x = await board("checking", { ...awaiting, language: "en" });
  b.core.ownerSays("how's #49 going?", "手机");
  expect(x.said()[0].text).toMatch(/^#49: .*hasn’t passed yet/);
});

test("R38 卡片和交付版本对不上：只说核实过的，写明几点、还在核实", async () => {
  const x = await board("reviewing", { verdict: { reviewId: "r1" }, review: "running", issue: { deliveryVersion: 4, status: "needs_user", note: "已通过" } });
  b.core.ownerSays("49 咋样了", "手机");
  expect(x.said()[0].text).toMatch(/截至 10:00.*评审正在看.*最新状态还在核实/);
  expect(x.said()[0].text).not.toContain("已通过");
  b.dispose();
});

test("R38 卡片指着的活其实是别的交付、别的卡、别的版本或别次点头：一个字都不借，只说还在核实", async () => {
  for (const issue of [{ deliveryId: "别的" }, { deliveryId: null }, { id: 50 }, { rev: 2 }, { act: "A2" }, { job: "J8" }] as Array<Partial<Issue>>) {
    const x = await board("blocked", { issue: { note: "看板旧备注", ...issue } });
    b.core.store.run("update deliveries set reason='另一件活的原因'");
    const { peekIssue } = b.core.packages[0] as unknown as { peekIssue(id: number): Issue | undefined };
    (b.core.packages[0] as unknown as { peekIssue(id: number): Issue | undefined }).peekIssue = () => peekIssue(49);
    b.core.ownerSays("49 咋样了", "手机");
    const [{ text }] = x.said() as Array<{ text: string }>;
    expect([issue, text]).toEqual([issue, expect.stringContaining("还在核实")]);
    expect(text).not.toMatch(/另一件活|看板旧备注|停下来|没有通过/);
    b.dispose();
  }
  // 改过又重新排上队的，上一轮的活不相干，照看板说。
  const again = await board("blocked", { issue: { status: "queued", rev: 2, act: "A2", waiting: "等 #48 完成" } });
  b.core.ownerSays("49 咋样了", "手机");
  expect(again.said()[0].text).toContain("等 #48 完成");
  expect(again.said()[0].text).not.toContain("核实");
});

test("R39 混着吩咐的、只有数字的、带附件的、答问题的、没这张卡的，都不走捷径，照旧先按住", async () => {
  const x = await board("checking", awaiting);
  let spoke = 0;
  const hold = b.core.gate.ownerSpoke.bind(b.core.gate);
  b.core.gate.ownerSpoke = () => { spoke++; hold(); };
  for (const body of ["49 怎么样，先别部署", "49", "都停了", "只读复核 46", "50 咋样了"]) b.core.ownerSays(body, "手机");
  b.core.ownerSays("49 咋样了", "手机", undefined, "主人回答待办 T1 的这个问题：选几号");
  b.core.loop.ownerSays({ who: "owner", name: "主人", channel: "手机", body: "49 咋样了", files: [{ id: "f", name: "图.png" } as never] });
  expect(spoke).toBe(7);
  expect(x.said().filter(row => row.how === "reply")).toEqual([]);
  expect(b.core.inbox.unfinished()).toBe(7);
});

test("R38 断电留下的进度问题，重启后当场答一次", async () => {
  const x = await board("checking", awaiting);
  b.core.inbox.put({ who: "owner", name: "主人", channel: "手机", body: "49 咋样了" });
  b.core.record("owner", "49 咋样了", "手机");
  await b.reboot();
  await b.core.idle();
  expect(x.said().filter(row => row.how === "reply")).toHaveLength(1);
  expect(x.failures()).toBe(0);
});

test("R38 指着的评审或那一次执行其实没有：不说评审有意见、正在看，也不说正在补做", async () => {
  const audit = { audit: { mail: 1, canRepair: true }, reviewId: "r1" };
  for (const [phase, more] of [
    ["checking", { ...awaiting, review: null }], ["checking", { ...awaiting, review: "failed" }], ["reviewing", { verdict: { reviewId: "r1" }, review: null }],
    ["reviewing", { verdict: { reviewId: "r1" }, review: "failed" }], ["reviewing", {}], ["editing", { verdict: audit, review: null }], ["unknown", { verdict: audit }],
    ["editing", { attempt: null }], ["checking", { ...awaiting, attempt: null }], ["editing", { attempt: { delivery_id: "别的" } }], ["editing", { attempt: { rev: 9 } }],
  ] as const) {
    const x = await board(phase, more as never);
    b.core.ownerSays("49 咋样了", "手机");
    const [{ text }] = x.said() as Array<{ text: string }>;
    expect([phase, more, text]).toEqual([phase, more, expect.not.stringMatching(/有了意见|正在看|正在补做|评审提了/)]);
    if ("attempt" in more || phase === "unknown") expect(text).toMatch(/没核清|核实/);
    b.dispose();
  }
});

test("R38 真有这份评审和这次执行的，照样说清楚：补做中、重新核对过版本的", async () => {
  await board("editing", { verdict: { audit: { mail: 1, canRepair: true, prior: "r1" } } });
  b.core.ownerSays("49 咋样了", "手机");
  expect(b.core.store.get("select text from conversation where how='reply'")?.text).toContain("原作者正在补做");
  b.dispose();
  await board("ready", { attempt: { job_ref: "J9" } }); // 后来要求推送时另立的一次核对，活号不一样
  b.core.ownerSays("49 咋样了", "手机");
  expect(b.core.store.get("select text from conversation where how='reply'")?.text).toContain("改好了");
});

test("R38 做到一半停了退回待定的，不说没开过工；还没停稳的也照实说", async () => {
  for (const [phase, more, yes] of [
    ["stopped", { job: "stopped", issue: { status: "triage", note: "做到一半叫停了，再开始会接着做" } }, "停了"],
    ["editing", { job: "running", issue: { status: "triage" } }, "还没确认停住"],
    ["blocked", { job: "failed", issue: { status: "triage", rev: 2 } }, "之前开过工"],
    ["blocked", { job: "failed", issue: { status: "queued" } }, "还没接着做"],
  ] as const) {
    const x = await board(phase, more as never);
    b.core.ownerSays("49 咋样了", "手机");
    const [{ text }] = x.said() as Array<{ text: string }>;
    expect(text).toContain(yes);
    expect(text).not.toMatch(/没有开工|还没开工/);
    b.dispose();
  }
  const fresh = await board("stopped", { issue: { status: "triage", job: null, deliveryId: null, deliveryVersion: 0 } });
  b.core.ownerSays("49 咋样了", "手机");
  expect(fresh.said()[0].text).toContain("没有开工");
});

test("R38 R39 重启时进度问题和别的话排在一起：问题当场答，别的话照旧等主脑、照旧按住", async () => {
  const x = await board("checking", awaiting);
  for (const body of ["帮我记一下", "49 咋样了", "先别部署"]) { b.core.inbox.put({ who: "owner", name: "主人", channel: "手机", body }); b.core.record("owner", body, "手机"); }
  await b.reboot();
  await b.core.idle();
  expect(x.said().filter(row => row.how === "reply")).toEqual([{ how: "reply", text: expect.stringMatching(/^#49 /) }]);
  expect(b.core.store.all("select body, state from inbox order by id")).toEqual([{ body: "帮我记一下", state: "new" }, { body: "49 咋样了", state: "done" }, { body: "先别部署", state: "new" }]);
  expect(b.core.inbox.ownerUnread()).toBe(true);
  expect(x.synced()).toBe(0);
});

test("R39 再看看带了附件、说明，或者没有交付：不走捷径，先按住，也不顺手同步看板", async () => {
  const x = await board("blocked", { options: { review: { inspectTarget: never, startReview: never, reviewStatus: never, stopReview: never } } });
  let spoke = 0;
  const hold = b.core.gate.ownerSpoke.bind(b.core.gate);
  b.core.gate.ownerSpoke = () => { spoke++; hold(); };
  b.core.loop.ownerSays({ who: "owner", name: "主人", channel: "手机", body: "再看看 49", files: [{ id: "f", name: "要求.txt" } as never] });
  b.core.loop.ownerSays({ who: "owner", name: "主人", channel: "手机", body: "再看看 49", note: "主人回答待办 T1 的这个问题：看哪张" });
  b.core.ownerSays("再看看 50", "手机");
  await b.core.idle();
  expect([spoke, x.synced(), x.said().filter(row => row.how === "reply")]).toEqual([3, 0, []]);
  expect(b.core.inbox.unfinished()).toBe(3);
  b.core.ownerSays("再看看 49", "手机");
  expect(spoke).toBe(3);
  expect(x.said().at(-1)).toMatchObject({ how: "reply", text: expect.stringContaining("复核") });
});
