import { afterEach, expect, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { AppSubjectDetailSchema, AppSubjectsSchema } from "../app/appSubjectsContract.ts";
import { feedOf } from "./app/feed.ts";
import { bench, type Bench } from "./exam/bench.ts";
import { subjectsOf } from "./subjects.ts";
import { waitingCount } from "./web/homeRows.ts";
import { stateOf } from "./web/state.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });

test("手动评审的原话在事项里有摘要，详情和手机卡保留全文、版本和未验证内容", async () => {
  const { core, clock } = lab = await bench();
  const text = "这里会漏回消息。\n" + "复现步骤".repeat(330) + "最后一步也要保留。";
  const review = { deliveryId: "sample", jobRef: "J42", phase: "done", rev: 1, version: 2, updatedAt: clock.now(),
    oid: "a".repeat(40), base: "b".repeat(40), paths: ["reply.ts"], requirements: ["回复发件人"],
    result: { text, findings: [], unchecked: ["没有运行测试"] } };
  Object.assign(core, { delivery: { list: () => [review], close() {} } });
  const snapshot = subjectsOf(core), row = snapshot.rows[0];
  expect(row.summary).toStartWith("这里会漏回消息。");
  expect(row.summary.length).toBeLessThanOrEqual(1000);
  expect(row.result).toMatchObject({ text, oid: review.oid, base: review.base, paths: review.paths, requirements: review.requirements });
  expect(Value.Check(AppSubjectsSchema, snapshot)).toBe(true);
  const detail = { snapshotVersion: snapshot.snapshotVersion, row };
  expect(Value.Check(AppSubjectDetailSchema, detail)).toBe(true);
  for (const invalid of ["", "x".repeat(16001)]) {
    expect(Value.Check(AppSubjectDetailSchema, { ...detail, row: { ...row, result: { ...row.result, text: invalid } } })).toBe(false);
  }
  const card = feedOf(core, 0).items.find(item => item.id === "J42");
  expect(card).toMatchObject({ card: { body: text + "\n看的是 aaaaaaaaaaaa\n没验：没有运行测试", evidence: [] } });
});

test("同一事项下两张不同批准各自有效，网页和设备只数一件，答完为零", async () => {
  const { core, todo, turn } = lab = await bench();
  const id = todo(true, "交付导出服务");
  const turns = await turn("other", "两个环境都需要核对", { todo: id });
  for (const project of ["export-preview", "export-production"]) {
    core.gate.request("deploy_production", { project, version: "1.0.0" }, turns);
  }
  core.record("proactive", "两个环境都等你点头", "主动", turns);
  const desktop = () => stateOf(core, {
    real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false, problem: null, devices: [],
    plugins: [], pages: [], spokeIn: null,
  });
  const expectWaiting = (n: number) => {
    expect(waitingCount(desktop())).toBe(n);
    expect(feedOf(core, 0).status.waiting).toBe(n);
    expect(subjectsOf(core).counts.waiting).toBe(n);
  };
  expectWaiting(1);
  const first = subjectsOf(core), row = first.rows.find(one => one.subjectKey === `todo:${id}`);
  expect(row?.pending).toHaveLength(2);
  const [one, other] = core.gate.open();
  expect(one.id).not.toBe(other.id);
  core.gate.decline(one.id);
  expectWaiting(1);
  const update = subjectsOf(core);
  expect(update.snapshotVersion).not.toBe(first.snapshotVersion);
  expect(update.rows.find(one => one.subjectKey === `todo:${id}`)?.pending).toHaveLength(1);
  core.gate.decline(other.id);
  expectWaiting(0);
});

test("已经在倒数的动作不计入待决事项", async () => {
  const { core, turn } = lab = await bench();
  core.gate.request("deploy_production", { project: "export", version: "1.0.0" }, await turn("owner", "把 export 1.0.0 上线"));
  expect(core.gate.open()).toHaveLength(1);
  expect(core.gate.open()[0].state).toBe("counting");
  expect(subjectsOf(core).counts.waiting).toBe(0);
  expect(feedOf(core, 0).status.waiting).toBe(0);
});

test("待回答的老问题排到第 101 条，也能从手机、网页和详情打开，列表仍按合同限 100 条", async () => {
  const { core, todo, clock } = lab = await bench();
  const id = todo(true, "该发给谁");
  core.store.run("update todos set next_kind='ask_owner',next_text='发给哪个团队？' where id=?", id);
  clock.set(clock.now() + 1000);
  for (let i = 0; i < 100; i++) core.todos.change("todo:new", "0", { op: "create", title: "后来记的事 " + i });
  const phone = feedOf(core, 0);
  expect(phone.status.waiting).toBe(1);
  expect(phone.items.some(one => one.type === "card" && one.card.intent === "subject_question" && one.card.headline === "该发给谁")).toBe(true);
  const web = stateOf(core, { real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
    problem: null, devices: [], plugins: [], pages: [], spokeIn: null });
  expect(web.todos.find(one => one.ref === "T" + id)?.asking).toBe(true);
  expect(web.subjectQuestions?.[0].subjectKey).toBe(`todo:${id}:question`);
  const { readSubjects } = await import("./subjectRoutes.ts");
  const query = async (suffix: string) => await (await readSubjects(core, "subjects", new URL("http://localhost/api/subjects" + suffix),
    { actor: "fixture", current: () => true })).json();
  expect(await query("?key=todo:" + id)).toMatchObject({ row: { title: "该发给谁" } });
  expect((await query("") as { rows: unknown[] }).rows).toHaveLength(100);
});

test("会话停下问主人时，角标和待办页一起出现，稍后处理和恢复也同步", async () => {
  const { remotePackage } = await import("./packages/remote/remote.ts");
  const { core, clock, dir } = lab = await bench();
  const heard = { agent: "codex", id: "one", cwd: "/demo", project: "项目", branch: "main", host: "本机",
    title: "给报表加导出", request: "帮我导出", said: "选哪种文件格式？", promptAt: clock.now(), stopAt: clock.now() + 1000, ended: false };
  const remote = remotePackage({ dir: dir + "/remote", now: () => clock.now(), judge: async () => true,
    sites: () => [{ name: "本机", id: "local", ask: async ask => ask.do === "list" ? [heard] : null }] });
  core.plug(remote);
  await remote.page!.show!("");
  clock.set(clock.now() + 180_000);
  const state = () => stateOf(core, { real: false, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
    problem: null, devices: [], plugins: [], pages: [{ id: "remote", name: "会话", view: remote.page!.view() }], spokeIn: null });
  const before = state();
  expect(waitingCount(before)).toBe(1);
  expect(before.subjectNotices).toHaveLength(1);
  const notice = before.subjectNotices![0];
  expect(notice).toMatchObject({ title: heard.title, question: heard.said });
  expect(notice.session).toMatch(/^session:[a-f0-9]{64}$/);
  const decision = core.snoozes.options(notice.key)!.decision;
  expect(before.dismissible?.[notice.key]).toBe(decision.version);
  core.snoozes.change(notice.key, decision.version, clock.now() + 60_000);
  expect(waitingCount(state())).toBe(0);
  expect(state().subjectNotices).toEqual([]);
  clock.set(clock.now() + 61_000);
  expect(state().subjectNotices).toEqual([notice]);
  expect(state().dismissible?.[notice.key]).toBe(core.snoozes.options(notice.key)!.decision.version);
  heard.ended = true;
  await remote.page!.show!("");
  expect(waitingCount(state())).toBe(0);
  expect(state().subjectNotices).toEqual([]);
});

test("Agent 汇报和顺带提议只通知，真正缺少选择才进待办，打开详情不会代答", async () => {
  const { remotePackage } = await import("./packages/remote/remote.ts");
  const { core, clock, dir } = lab = await bench();
  const heard = { agent: "codex", id: "one", cwd: "/demo", project: "项目", branch: "main", host: "本机",
    title: "导出报表", request: "导出", said: "", promptAt: clock.now(), stopAt: clock.now() + 1000, ended: false };
  const verdicts = [false, false, false, true];
  const remote = remotePackage({ dir: dir + "/remote", now: () => clock.now(), judge: async () => verdicts.shift()!,
    sites: () => [{ name: "本机", id: "local", ask: async ask => ask.do === "list" ? [heard] : ask.do === "read" ? [] : null }] });
  core.plug(remote);
  clock.set(clock.now() + 180_000);
  for (const [said, count] of [["导出成功。", 0], ["导出失败，文件不存在。", 0], ["导出成功，要不要我顺便帮你提交？", 0], ["导出前还要选择格式，CSV 还是 Excel？", 1]] as const) {
    heard.said = said;
    const { sessions } = await remote.page!.show!("") as import("../app/appSessionContract.ts").AppAgentSessionList;
    expect(sessions[0].asking).toBe(!!count);
    await remote.page!.show!(sessions[0].subject_key!);
    const feed = feedOf(core, 0);
    expect(feed.status.waiting).toBe(count);
    expect(feed.items.find(item => item.type === "card")).toMatchObject({ card: { kind: count ? "decide" : "delivered" } });
    const desktop = stateOf(core, { real: false, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
      problem: null, devices: [], plugins: [], pages: [], spokeIn: null });
    expect(waitingCount(desktop)).toBe(count);
    expect(desktop.subjectNotices).toHaveLength(count);
  }
});

test("只补会话批准与核对交付，不重复已有问题、看板、授权和审批卡", async () => {
  const { subjectNotices } = await import("./web/subjectNotices.ts");
  const pending = (subjectKey: string) => ({ subjectKey, kind: "question" as const, version: "v", question: "请核对" });
  const item = { next: "decision" as const, title: "检查结果", subjectKey: "todo:1" };
  const rows = [
    { ...item, pending: ["todo:1:question", "todo:1:pickCommit", "issue:1:question", "ask:1:W1", "grant:G1", "action:A1", "delivery:abc:prepare"].map(pending) },
    { ...item, subjectKey: "session-card:codex:123", pending: [pending("card:approval:session:one")] },
    { ...item, next: null, pending: [] },
  ];
  expect(subjectNotices(rows)).toEqual([
    { key: "delivery:abc:prepare", title: "检查结果", question: "请核对" },
    { key: "card:approval:session:one", title: "检查结果", question: "请核对", session: "codex:123" },
  ]);
});

test("关掉看板提问只移除本次待办，重启不回来，新问题照常显示，旧按钮不能关掉新问题", async () => {
  const { writeSubject } = await import("./subjectRoutes.ts");
  const { homeOf } = await import("./web/homeRows.ts");
  const issue = { id: 7, rev: 1, title: "导出报表", note: "选哪种格式？", status: "needs_user" as const,
    updated: Date.now(), bind: null, todo: null, job: null, deliveryId: null };
  const b = lab = await bench({ packages: [{ id: "issues", actions: [], subjectIssues: () => [issue] }] });
  const state = () => stateOf(b.core, { real: false, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
    problem: null, devices: [], plugins: [], pages: [{ id: "issues", name: "看板", view: { issues: [issue] } }], spokeIn: null });
  const current = () => homeOf(state(), b.clock.now()).issues.map(one => one.id);
  const question = state().subjectQuestions![0];
  const dismiss = (requestId: string) => writeSubject(b.core, { op: "dismiss", subjectKey: question.subjectKey, version: question.version, requestId },
    { actor: "test", current: () => true });
  expect(current()).toEqual([7]);
  expect((await dismiss("dismiss-one")).status).toBe(200);
  expect((await dismiss("dismiss-one")).status).toBe(200);
  expect(current()).toEqual([]);
  expect(waitingCount(state())).toBe(0);
  expect(feedOf(b.core, 0).status.waiting).toBe(0);
  expect(issue.status).toBe("needs_user");
  await b.reboot(86400);
  expect(current()).toEqual([]);
  issue.rev++;
  issue.note = "发给谁？";
  expect((await dismiss("dismiss-two")).status).toBe(409);
  expect(current()).toEqual([7]);
  expect(waitingCount(state())).toBe(1);
});

test("关闭普通会话提醒不代答，不留在稍后列表，也不能借关闭跳过审批", async () => {
  const { writeSubject } = await import("./subjectRoutes.ts");
  const { subjectProjection } = await import("./subjects.ts");
  const { remotePackage } = await import("./packages/remote/remote.ts");
  const { core, clock, dir, turn } = lab = await bench();
  const heard = { agent: "codex", id: "one", cwd: "/demo", project: "项目", branch: "main", host: "本机",
    title: "导出", said: "选哪个？", promptAt: clock.now(), stopAt: clock.now() + 1000, ended: false };
  const remote = remotePackage({ dir: dir + "/remote", now: () => clock.now(), judge: async () => true,
    sites: () => [{ name: "本机", id: "local", ask: async ask => ask.do === "list" ? [heard] : null }] });
  core.plug(remote);
  await remote.page!.show!("");
  clock.set(clock.now() + 180_000);
  const close = (key: string) => {
    const { subjectKey, version } = core.snoozes.options(key)!.decision;
    return writeSubject(core, { op: "dismiss", subjectKey, version, requestId: crypto.randomUUID() }, { actor: "test", current: () => true });
  };
  const key = subjectsOf(core).rows.flatMap(row => row.pending)[0].subjectKey;
  expect((await close(key)).status).toBe(200);
  expect(subjectProjection(core).later).toEqual([]);
  expect(feedOf(core, 0).items.some(item => item.type === "card")).toBe(false);
  heard.stopAt += 1000;
  await remote.page!.show!("");
  expect(subjectsOf(core).counts.waiting).toBe(1);
  core.gate.request("deploy_production", { project: "export", version: "1.0.0" }, await turn("other", "上线"));
  lab.end();
  const approval = core.gate.open()[0];
  expect((await close("A" + approval.id)).ok).toBe(false);
  expect(core.gate.row(approval.id)?.state).toBe("card");
});
