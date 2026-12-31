import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { fauxBrain } from "../../exam/faux.ts";
import { feedOf } from "../../app/feed.ts";
import type { Mail } from "../../inbox.ts";
import { viewText } from "../../view.ts";
import { todayTalk } from "../../web/history.ts";
import { issueFixture } from "./issueFixture.ts";
import { issuesPackage } from "./issues.ts";

let lab: Awaited<ReturnType<typeof issueFixture>>;
const dirs: string[] = [];
afterEach(() => { lab?.bench.dispose(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const talk = () => todayTalk(lab.bench.core.store, lab.bench.clock.now()).talk.filter(line => line.how === "proactive");
const uses = (name: string, args: Parameters<typeof call>[1]) => say(call(name, args), { stopReason: "toolUse" });

async function checked(issues?: number[]) {
  const text = await lab.use("check_issue_reports", { issues });
  const { core } = lab.bench;
  viewText(core, core.loop.current!); // 下一轮模型拿到工具结果
  return text;
}

async function prepare(count = 1) {
  lab = await issueFixture(dirs);
  await lab.plan(...Array.from({ length: count }, () => ({})));
  await lab.drag(Array.from({ length: count }, (_, i) => i + 1), "queued");
}

// 用看板实际派单后的回信，模拟主脑验收通过。
async function finish(id: number) {
  const { bench: b } = lab;
  await lab.finish("J" + id);
  await lab.drag([id], "done");
  const mail = b.core.store.get<Mail>("select * from inbox where who='result' and name=?", "活 J" + id)!;
  const turn = await b.turn("result", mail.body, { name: mail.name, followsUp: true });
  b.core.inbox.done(turn.mails.map(one => one.id));
  b.core.inbox.take([mail.id]);
  turn.mails = [mail];
  turn.channel = mail.channel;
  return turn;
}

test("看板只存待复查的编号，主脑能在自己选的时刻合并两件或跳过一件", async () => {
  await prepare(3);
  const { bench: b, use } = lab;
  for (const id of [1, 2, 3]) {
    const turn = await finish(id);
    expect(viewText(b.core, turn)).toContain("check_issue_reports");
    expect(await use("tell_owner", { when: "later", at: "2027-03-08 10:17" })).toContain("10:17");
    b.end();
  }
  expect(talk()).toEqual([]);
  expect(b.core.store.all("select * from conversation where held=1")).toHaveLength(0);
  expect(b.core.inbox.unfinished()).toBe(0);
  expect(b.core.alarms.waiting()).toEqual([]);
  expect(b.core.nextAt()).toBe(Date.parse("2027-03-08T10:17"));
  const seen: string[] = [];
  const { brain, left } = await fauxBrain([
    context => { seen.push(JSON.stringify(context.messages)); return uses("check_issue_reports", { issues: [1, 3] }); },
    context => { seen.push(JSON.stringify(context.messages)); return uses("tell_owner", { issues: [1, 3], text: "两处都已改好。" }); },
    uses("tell_owner", { issues: [2], when: "skip" }), say(""),
  ]);
  b.swap({ brain, packages: [issuesPackage({ dir: lab.dir, home: () => "/home/me", own: () => undefined, now: () => b.clock.now() })] });
  await b.reboot(16 * 60);
  await b.core.idle();
  expect(seen).toEqual([]);
  await b.pass(60);
  expect(left()).toBe(0);
  for (const id of [1, 2, 3]) expect(seen[0]).toContain("Issue #" + id);
  expect(seen[1]).toContain("第 3 件");
  expect(talk()).toMatchObject([{ from: "看板", text: "两处都已改好。" }]);
  expect(b.core.inbox.unfinished()).toBe(0);
  await b.pass(60);
  expect(talk()).toHaveLength(1);
});

test("没核对不发，核对后看板又变了也不能照旧发，重新检查后可说最新状态", async () => {
  await prepare();
  await finish(1);
  const tell = (text: string) => lab.use("tell_owner", { text, reply: "just_fyi" });
  expect(await tell("旧结论")).toContain("check_issue_reports");
  expect(await checked()).toContain("第 1 件");
  await lab.drag([1], "triage");
  expect(await tell("旧结论")).toContain("重新核对");
  expect(talk()).toEqual([]);
  expect(await checked()).toContain("待定");
  await tell("你已把这件事移回待定。");
  await tell("换个说法重复一次");
  expect(talk()).toMatchObject([{ from: "看板", text: "你已把这件事移回待定。" }]);
});

test("原来的 next_report 在晚间只叫醒主脑，不投递过期原文，主脑可以决定静默", async () => {
  await prepare();
  const { bench: b } = lab;
  await finish(1);
  await lab.use("tell_owner", { when: "next_report", text: "只做了本地提交，还没推送。" });
  b.end();
  b.clock.set(Date.parse("2027-03-08T19:59"));
  const { brain, left } = await fauxBrain([say("")]);
  b.core.options.brain = brain;
  await b.pass(60);
  expect(left()).toBe(0);
  expect(talk()).toEqual([]);
  expect(b.core.inbox.unfinished()).toBe(0);
});

test("临时改主意，下一件完成时可提前把上次留的事一起说；原定时间不再重复", async () => {
  await prepare(2);
  const { bench: b, use } = lab;
  await finish(1);
  await use("tell_owner", { when: "later", at: "2027-03-08 18:33" });
  b.end();
  const turn = await finish(2);
  expect(viewText(b.core, turn)).toContain("18:33");
  expect(await checked([1, 2])).toContain("第 1 件");
  await use("tell_owner", { text: "两件都做完了。" });
  b.end();
  await b.pass(9 * 3600);
  expect(b.core.inbox.unfinished()).toBe(0);
  expect(talk()).toMatchObject([{ text: "两件都做完了。" }]);
});

test("真要主人选择时保留即时操作，不把别的来信、同名独立任务混进看板", async () => {
  await prepare();
  const { bench: b, use } = lab;
  await finish(1);
  await use("tell_owner", { reply: "choose", text: "用哪种格式？", choices: ["CSV", "Excel"], when: "next_report" });
  const feed = feedOf(b.core, 0);
  expect(feed.items.some(item => item.type === "card" && item.card.intent === "subject_question" && item.card.headline === "用哪种格式？")).toBe(true);
  expect(feed.items.some(item => item.type === "message" && item.text === "用哪种格式？")).toBe(false);
  await b.turn("result", "Issue #1 已完成", { name: "活 J999", followsUp: true });
  await use("tell_owner", { text: "独立任务的消息", when: "next_report" });
  b.end();
  await b.pass(10 * 3600);
  expect(talk().at(-1)).toMatchObject({ text: "独立任务的消息", from: "主动" });
});

test("升级前的老稿有看板来源才转为复查，其他原话照常送达，旧结论不能从对话历史捞出来", async () => {
  await prepare();
  const { bench: b, use } = lab;
  const original = await finish(1);
  const { core } = b;
  const mail = original.mails[0];
  const id = core.journal.newTurn(`#${mail.id} ${mail.name}`);
  core.record("proactive", "过时的推送结论", "主动", { ...original, id }, true);
  core.record("proactive", "普通早晚汇报", "主动", undefined, true);
  b.end();
  const { brain, left } = await fauxBrain([uses("check_issue_reports", { issues: [1] }), uses("tell_owner", { text: "现在已重新核对过。" }), say("")]);
  core.options.brain = brain;
  await b.pass(10 * 3600);
  expect(left()).toBe(0);
  expect(talk().map(row => row.text)).toEqual(["普通早晚汇报", "现在已重新核对过。"]);
  await b.turn("owner", "查一下");
  expect(await use("look_history", { query: "过时的推送结论" })).not.toContain("过时的推送结论");
});

test("两次回信指向同一版验收结果时不重复报，换成新状态才可再说", async () => {
  await prepare();
  const { bench: b, use } = lab;
  const first = await finish(1);
  await checked();
  await use("tell_owner", { text: "这件已通过。" });
  const again = await b.turn("result", "再次收到验收结果", { name: "活 J1", followsUp: true });
  again.mails[0].channel = first.mails[0].channel;
  await checked();
  await use("tell_owner", { text: "再报一次。" });
  expect(talk().map(line => line.text)).toEqual(["这件已通过。"]);
  await lab.drag([1], "triage");
  await checked();
  await use("tell_owner", { text: "这件已经回到待定。" });
  expect(talk().map(line => line.text)).toEqual(["这件已通过。", "这件已经回到待定。"]);
});

test("重写待定单不沿用旧任务结论，取消全部后不再唤醒", async () => {
  await prepare();
  const { bench: b, use } = lab;
  await finish(1);
  await lab.drag([1], "triage");
  await lab.outside({ act: "edit", issue: 1, title: "完全不同的任务" });
  expect(await checked()).toContain("前一版");
  await use("tell_owner", { when: "later", at: "2027-03-09 09:30" });
  b.end();
  await b.core.stop(["all"], "主人叫停");
  expect(b.core.issueReports.nextAt()).toBeUndefined();
  await b.pass(24 * 3600);
  expect(talk()).toEqual([]);
});

test("从看板派活到晚些时候复查：临时 Git 远端后来推了两版，主脑拿到的是当前证据", async () => {
  const { openShop, REF } = await import("../delivery/shopFixture.ts");
  const x = await openShop({ ai({ repo, ran }) {
    repo.edit();
    ran();
    return "本地完成。提交：" + repo.commit("导出加单位", "export.txt");
  } });
  try {
    const { core, clock } = x.b;
    const board = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: name => x.nodes.homeOf(name), own: () => undefined });
    core.plug(board);
    await board.page!.press({ act: "create", project: "~/repo", goal: "给导出加上单位并测试", queue: true });
    await x.b.settle();
    const accepted = await x.accept();
    expect(accepted.issue?.id).toBe(1);
    expect(accepted.phase).toBe("delivered");
    const mail = core.store.get<Mail>("select * from inbox where key=?", "change-result:" + accepted.attemptId)!;
    const turn = await x.b.turn("result", mail.body, { name: mail.name, followsUp: true });
    core.inbox.done(turn.mails.map(m => m.id));
    turn.mails = [mail];
    turn.channel = mail.channel;
    const reports = core.issueReports;
    expect(reports.current(turn)).toBe(1);
    const before = await reports.check(turn);
    expect(before).toContain("当前远端分支不含");
    core.store.tx(() => reports.decide(turn, [1], Date.parse("2027-03-08T16:30"), ""));
    x.b.end();
    x.repo.write("later.txt", "后面的改动");
    x.repo.commit("另一件事", "later.txt");
    x.repo.git("push", "-q", "origin", REF);
    clock.set(Date.parse("2027-03-08T16:30"));
    reports.tick(clock.now());
    const wake = core.store.get<Mail>("select * from inbox where key like 'issue-report:%' and state='new'")!;
    const review = { ...turn, from: "self" as const, mails: [wake], name: wake.name, channel: wake.channel };
    const evidence = await reports.check(review);
    expect(evidence).toContain("远端已包含该提交，且有后续提交");
    expect(evidence).toContain("当前线上版本未核实");
    expect(evidence).not.toContain("当前远端分支不含");
    expect(x.asks).toHaveLength(1);
    expect(x.orders).toEqual([]);
  } finally { await x.close(); }
}, 25000);

test("主脑把查询和成稿一起交来，不能在看到核验结果前把旧话发出去", async () => {
  await prepare();
  const { bench: b } = lab;
  await finish(1);
  await lab.use("tell_owner", { when: "later", at: "2027-03-08 10:03" });
  b.end();
  const { brain, left } = await fauxBrain([
    say([call("check_issue_reports", {}), call("tell_owner", { text: "提前写的旧话" })], { stopReason: "toolUse" }),
    uses("tell_owner", { text: "看过最新记录后再说。" }),
    say(""),
  ]);
  b.core.options.brain = brain;
  await b.pass(180);
  expect(left()).toBe(0);
  expect(talk().map(line => line.text)).toEqual(["看过最新记录后再说。"]);
});

test("半夜复查后可另选白天的时间，过了早间巡视也不提前发", async () => {
  await prepare();
  const { bench: b } = lab;
  await finish(1);
  await lab.use("tell_owner", { when: "later", at: "2027-03-09 01:23" });
  b.end();
  const { brain, left } = await fauxBrain([
    uses("tell_owner", { when: "later", at: "2027-03-09 09:42" }), say(""),
    uses("check_issue_reports", {}), uses("tell_owner", { text: "昨晚的改动已经验过了。" }), say(""),
  ]);
  b.core.options.brain = brain;
  const advance = async (time: string) => { b.clock.set(Date.parse("2027-03-09T" + time)); await b.pass(0); };
  await advance("01:23");
  expect(left()).toBe(3);
  await advance("08:00");
  expect(talk()).toEqual([]);
  expect(left()).toBe(3);
  await advance("09:42");
  expect(talk().map(row => row.text)).toEqual(["昨晚的改动已经验过了。"]);
  expect(left()).toBe(0);
});

test("验收信迟到时沿派单记录找到重新开工的那张单，不拿旧结论当现状", async () => {
  await prepare();
  const { bench: b } = lab;
  const old = await finish(1);
  await lab.drag([1], "triage");
  await lab.drag([1], "queued");
  expect(lab.board().issues[0].job).toBe("J2");
  const latest = await b.turn("result", "上一轮做完了", { name: "活 J1", followsUp: true });
  latest.channel = latest.mails[0].channel = old.channel;
  expect(b.core.issueReports.current(latest)).toBe(1);
  expect(await checked()).toContain("看板：在做");
  expect(talk()).toEqual([]);
});

function lastStatus() {
  return lab.bench.core.store.get("select r.status from tool_results r join journal j on j.id=r.call_id where j.status='tell_owner' order by j.id desc limit 1")?.status;
}
const notify = (text: string) => lab.use("tell_owner", { reply: "just_fyi", text });

test("R25 一次过期只重核，持续变更或没有权限仍明确失败", async () => {
  await prepare();
  await finish(1);
  await checked();
  await lab.drag([1], "triage");
  expect(await notify("上一轮完成")).toContain("已重核");
  expect(lastStatus()).toBe("skipped");
  expect(talk()).toHaveLength(0);
  await lab.use("tell_owner", { issues: [2], reply: "just_fyi", text: "另一张卡" });
  expect(lastStatus()).toBe("failed");
  const pack = lab.pack(), original = pack.reportIssue!;
  let n = 0;
  pack.reportIssue = ref => {
    const row = original(ref);
    return row && { ...row, updated: row.updated + ++n };
  };
  expect(await lab.use("check_issue_reports", {})).toContain("没做");
  expect(n).toBeGreaterThanOrEqual(4);
  expect(talk()).toHaveLength(0);
});

test("R25 同版结果刷新时间和重复回信都不重报，实际状态变化仍可更正", async () => {
  await prepare();
  const first = await finish(1);
  await checked();
  await notify("已完成");
  const pack = lab.pack(), original = pack.reportIssue!;
  pack.reportIssue = ref => {
    const row = original(ref);
    return row && { ...row, updated: row.updated + 100 };
  };
  const turn = await lab.bench.turn("result", "同一版又来了", { name: "活 J1", followsUp: true });
  turn.channel = turn.mails[0].channel = first.channel;
  await checked();
  await notify("换个说法又报了");
  expect(talk().map(m => m.text)).toEqual(["已完成"]);
  expect(lastStatus()).toBe("skipped");
  await lab.drag([1], "triage");
  await checked();
  await notify("已改回待定");
  expect(talk().map(m => m.text)).toEqual(["已完成", "已改回待定"]);
});

test("R22/R33 活还在做只更新原卡，他人不能代订阅，主人明确订阅后可取消", async () => {
  await prepare();
  const b = lab.bench;
  async function progress(n: number) {
    const turn = await b.turn("result", "正在补做", { name: "活 J1", followsUp: true });
    turn.channel = turn.mails[0].channel = "code";
    await checked();
    await notify("第" + n + "轮");
  }
  await b.turn("other", "Issue #1 每轮都汇报");
  await progress(1);
  expect(talk()).toHaveLength(0);
  await b.turn("owner", "Issue #1 每轮都汇报");
  await progress(2);
  expect(talk().map(m => m.text)).toEqual(["第2轮"]);
  await b.turn("owner", "不再汇报 Issue #1 进度");
  await progress(3);
  expect(talk()).toHaveLength(1);
});

test("R33 同一批次只在全部完成后汇报一次", async () => {
  await prepare(3);
  for (const id of [1, 2]) {
    await finish(id);
    await checked();
    await notify("完成了第" + id + "个");
    expect(talk()).toHaveLength(0);
  }
  await finish(3);
  const report = await checked();
  for (const id of [1, 2, 3]) expect(report).toContain("Issue #" + id);
  await notify("同批三件全部完成");
  expect(talk().map(m => m.text)).toEqual(["同批三件全部完成"]);
});

test("R26 只有当前原卡可以关联选择，另一卡或旧轮次均不可代答", async () => {
  await prepare(2);
  const t = await finish(1), { issueReports } = lab.bench.core;
  expect(issueReports.question(t, [1])).toMatchObject({ id: 1, rev: 1 });
  expect(() => issueReports.question(t, [2])).toThrow();
  expect(() => issueReports.question(t, [1, 2])).toThrow();
  await lab.drag([1], "triage");
  await lab.drag([1], "queued");
  expect(() => issueReports.question(t, [1])).toThrow();
});

test("R33 发布仍在进行而暂停未确认，紧急风险不能被当作普通进度隐藏", async () => {
  const { openShop } = await import("../delivery/shopFixture.ts");
  const { businessPause } = await import("../../collaboration/commands.ts");
  const waiting = Promise.withResolvers<string>();
  const x = await openShop({ ai: () => waiting.promise });
  try {
    const { core, clock } = x.b;
    const board = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: () => x.dir, own: () => undefined });
    core.plug(board);
    await board.outside!({ act: "create", by: "测试", issues: [{ title: "更新首页", project: "~/repo", body: "验收：远端内容正确", then: "push" }] }, "本机");
    await board.page!.press({ act: "move", issues: [1], to: "queued" });
    await x.b.pass(6);
    await x.until(() => expect(x.asks).toHaveLength(1));
    const turn = await x.b.turn("result", "准备推送", { name: "活 J1", followsUp: true });
    turn.channel = turn.mails[0].channel = "code";
    await core.issueReports.check(turn);
    viewText(core, turn);
    await businessPause(core, 1, await x.b.turn("owner", "先别推送"));
    expect(core.issueReports.decide(turn, [1], "now", "普通进展")).toContain("已重核");
    const current = await x.b.turn("result", "执行机还在写", { name: "活 J1", followsUp: true });
    current.channel = current.mails[0].channel = "code";
    expect(await core.issueReports.check(current)).toContain("风险");
    viewText(core, current);
    core.issueReports.decide(current, [1], "now", "暂停尚未确认，仍有推送风险");
    expect(core.store.all("select text from conversation where how='proactive'")).toEqual([{ text: "暂停尚未确认，仍有推送风险" }]);
    expect(x.pushed).toHaveLength(0);
  } finally {
    waiting.resolve("没提交，未推送");
    await x.close();
  }
}, 15000);

test("R26 旧版选择和 ask_owner 对同卡同问题只出一张卡，换卡号不能混入", async () => {
  await prepare(2);
  await finish(1);
  const args = { text: "导出哪种格式？", about: "导出格式", choices: ["CSV", "Excel"], issues: [1] };
  expect(await lab.use("tell_owner", { ...args, reply: "choose" })).not.toContain("没做");
  await lab.use("ask_owner", { ...args, text: "选择输出格式？" });
  expect(await lab.use("ask_owner", { ...args, issues: [2] })).toContain("没做");
  expect(lab.bench.core.store.all("select id from todos where next_kind='ask_owner'")).toHaveLength(1);
  expect(talk()).toHaveLength(1);
});

test("R22/R24 已在返工或暂停查因时不发进展，不请主人选继续，诊断只唤醒一次", async () => {
  const { openShop } = await import("../delivery/shopFixture.ts");
  const x = await openShop({ ai: ({ n, repo, ran }) => {
    ran("bun test", 1);
    repo.append("export.txt", n + "\n");
    return "提交：" + repo.commit("导出", "export.txt");
  } });
  try {
    const { core, clock } = x.b;
    const board = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: () => x.dir, own: () => undefined });
    core.plug(board);
    await board.page!.press({ act: "create", project: "~/repo", goal: "导出单位", queue: true });
    for (let n = 1; n <= 3; n++) {
      const v = await x.done();
      const turn = await x.b.turn("result", "没通过", { name: "活 " + v.jobRef, followsUp: true });
      turn.channel = turn.mails[0].channel = "code";
      expect(core.issueReports.current(turn)).toBe(1);
      x.judge("fail", "单位仍缺失");
      await x.until(() => expect(board.reportIssue!(1)?.job).toBe("J" + Math.min(n + 1, 3)));
      await core.issueReports.check(turn);
      viewText(core, turn);
      core.issueReports.decide(turn, [1], "now", "还在验收，是否继续？");
      expect(core.store.all("select text from conversation where how='proactive'")).toHaveLength(0);
      expect(() => core.issueReports.question(turn, [1])).toThrow();
    }
    expect(x.now()?.phase).toBe("blocked");
    core.issueReports.tick(clock.now());
    core.issueReports.tick(clock.now());
    expect(core.store.all("select id from inbox where key like 'issue-report:1:%' and state='scheduled'")).toHaveLength(1);
    expect(x.asks).toHaveLength(3);
  } finally { await x.close(); }
}, 15000);
