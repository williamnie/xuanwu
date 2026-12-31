import { afterEach, expect, test } from "bun:test";
import type { Mail } from "../../inbox.ts";
import { subjectsOf } from "../../subjects.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { openShop, type Shop } from "../delivery/shopFixture.ts";
import { issuesPackage } from "./issues.ts";
import type { ContractDesk } from "./diagnosis.ts";

let x: Shop;
afterEach(async () => { await x?.close(); });
const sample = (kind = "defect", evidence = "export.txt:1") => ({
  requirementId: "r1", cause: "单位缺失", input: "3600", expected: "3600 秒", actual: "3600", kind, evidence,
});
function failure(kind?: string, plan?: string, evidence?: string) {
  const v = x.now()!;
  return { deliveryId: v.deliveryId, rev: v.rev, candidateId: v.candidateId, attemptId: v.attemptId,
    ...(plan && { plan }), ...(kind && { cases: [sample(kind, evidence)] }),
    items: [{ requirementId: "r1", verdict: "fail", reason: "缺少单位", refs: v.evidence.map(e => e.id) }] };
}
async function stop(kind?: string, contracts?: ContractDesk) {
  x = await openShop({ ai({ repo, n, ran }) {
    ran();
    repo.append("export.txt", n + "\n");
    return "提交：" + repo.commit("导出", "export.txt");
  } });
  const { core, clock } = x.b;
  const board = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: () => x.dir, own: () => undefined, contracts });
  core.plug(board);
  await board.page!.press({ act: "create", project: "~/repo", goal: "导出单位", queue: true });
  for (let i = 0; i < (kind === "interface" ? 1 : 3); i++) {
    const v = await x.done();
    x.changes().check(failure(kind), v.attemptId);
  }
  await x.until(() => expect(board.reportIssue!(1)?.status).toBe("needs_user"));
  expect(x.now()?.phase).toBe("blocked");
  return { core, board, clock };
}
async function wake() {
  const { core, clock } = x.b;
  clock.set(clock.now() + 3600_000);
  core.issueReports.tick(clock.now());
  const mail = core.store.get<Mail>("select * from inbox where key like 'issue-report:1:diagnose-%' and state='new' order by id desc limit 1");
  expect(mail).toBeDefined();
  const turn = await x.b.turn("self", mail!.body, { name: mail!.name });
  core.inbox.done(turn.mails.map(m => m.id));
  core.inbox.take([mail!.id]);
  turn.mails = [mail!];
  turn.channel = mail!.channel;
  const facts = await core.issueReports.check(turn);
  viewText(core, turn);
  return { turn, facts };
}
async function act(name: string, args: object) {
  const op = buildTools(x.b.core).find(o => o.name === name)!;
  return (await op.execute("call", args as never, undefined, undefined, undefined as never)).content[0] as { text: string };
}

test("R24 停止后等待诊断，到点可问一次真正的取舍，不能既提问又重复报告", async () => {
  const { core } = await stop();
  expect(subjectsOf(core).rows.find(row => row.issueId === 1)?.next).toBe("wait");
  const { turn, facts } = await wake();
  expect(facts).toContain("反例");
  expect(subjectsOf(core).counts.waiting).toBe(1);
  const args = { issues: [1], text: "缺少结果样例，改用旧格式还是先暂停？", choices: ["保留旧格式", "暂停"] };
  expect((await act("ask_owner", args)).text).not.toContain("没做");
  await act("tell_owner", { ...args, reply: "choose" });
  await act("tell_owner", { text: "还有阻塞", issues: [1], reply: "just_fyi" });
  expect(core.store.all("select id from todos where state='open' and next_kind='ask_owner'")).toHaveLength(1);
  expect(core.store.all("select id from conversation where how='proactive'")).toHaveLength(1);
  expect(subjectsOf(core).counts.waiting).toBe(1);
  expect(x.asks).toHaveLength(3);
  core.inbox.done(turn.mails.map(m => m.id));
});

test("R52 旧方案不能重复派单，本版新证据和新方案只续原作者一次", async () => {
  await stop("defect");
  const { facts } = await wake();
  expect(facts).toContain(x.now()!.attemptId);
  const old = failure("defect", "重新识别格式");
  expect((await act("record_delivery_check", old)).text).toContain("没做");
  const next = failure("defect", "先校验序列化单位", "export.txt:2");
  expect((await act("record_delivery_check", next)).text).not.toContain("没做");
  await act("record_delivery_check", next);
  await x.done();
  expect(x.asks).toHaveLength(4);
  expect(x.asks[3]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
  expect(x.asks[3].prompt).toContain("先校验序列化单位");
});

test("R52 缺接口时未获集成回执不派作者，具名接手、合同更新后按同一交接号恢复", async () => {
  const accepted: string[] = [];
  let resolved = false;
  const { core } = await stop("interface", {
    receive(handoff) {
      expect(handoff.cases[0].input).toBe("3600");
      accepted.push(handoff.key);
      return { key: handoff.key, owner: "本机集成者" };
    },
    resolution(key) {
      return resolved ? { key, owner: "本机集成者", baseline: x.repo.head(), evidence: "接口已区分秒和毫秒" } : undefined;
    },
  });
  const first = await wake();
  expect(first.facts).toContain("本机集成者");
  expect(accepted).toHaveLength(1);
  expect(subjectsOf(core).counts.waiting).toBe(0);
  const next = failure("defect", "使用新增的单位字段", "export.txt:3");
  expect((await act("record_delivery_check", next)).text).toContain("没做");
  expect(x.asks).toHaveLength(1);
  core.inbox.done(first.turn.mails.map(m => m.id));
  x.b.end();
  resolved = true;
  const again = await wake();
  expect(again.facts).toContain("接口已区分秒和毫秒");
  expect((await act("record_delivery_check", next)).text).not.toContain("没做");
  await x.done();
  expect(accepted).toHaveLength(1);
  expect(x.asks).toHaveLength(2);
  expect(x.asks[1].prompt).toContain("接口已区分秒和毫秒");
});

test("R52 集成尚无人认领时明确显示缺口，撤销原卡后旧复查不能恢复派工", async () => {
  const { board, core } = await stop("interface");
  const { facts } = await wake();
  expect(facts).toContain("尚无集成者");
  expect(subjectsOf(core).counts.waiting).toBe(1);
  const args = failure("defect", "修改接口", "export.txt:2");
  await board.page!.press({ act: "move", issues: [1], to: "cancelled" });
  expect((await act("record_delivery_check", args)).text).toContain("没做");
  expect(x.asks).toHaveLength(1);
});

test("R52 实际看板入口按原反例认领，原作者拿到合同修订后只恢复一次", async () => {
  const { board, core } = await stop("interface");
  const first = await wake();
  core.inbox.done(first.turn.mails.map(m => m.id));
  x.b.end();
  const pending = await board.page!.show!("contract?issue=1") as { key: string; cases: { input: string }[] };
  expect(pending.cases[0].input).toBe("3600");
  const info = { act: "contract", issue: 1, key: pending.key, owner: "集成负责人" };
  await expect(Promise.resolve().then(() => board.outside!(info, "本机"))).rejects.toThrow();
  await board.page!.press(info);
  await expect(board.page!.press({ ...info, owner: "其他人", baseline: x.repo.head(), evidence: "改好了" })).rejects.toThrow();
  await board.page!.press({ ...info, baseline: x.repo.head(), evidence: "共享字段含单位" });
  const { facts } = await wake();
  expect(facts).toContain("共享字段含单位");
  expect((await act("record_delivery_check", failure("defect", "使用单位字段", "export.txt:3"))).text).not.toContain("没做");
  await x.done();
  expect(x.asks).toHaveLength(2);
});
