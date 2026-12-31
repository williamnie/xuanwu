import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { Mail } from "./inbox.ts";
import { issueFixture } from "./packages/issues/issueFixture.ts";
import { issuesPackage } from "./packages/issues/issues.ts";
import { subjectsOf } from "./subjects.ts";

let lab: Awaited<ReturnType<typeof issueFixture>>;
const dirs: string[] = [];
afterEach(() => { lab?.bench.dispose(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const options = { text: "导出用哪种格式？", about: "导出格式", choices: ["CSV", "Excel"], issues: [1] };
async function prepare() {
  lab = await issueFixture(dirs);
  await lab.plan({});
  await lab.drag([1], "queued");
  await lab.finish("J1");
  await lab.drag([1], "needs_user");
  const { bench } = lab, { core } = bench;
  const receipt = core.store.get<Mail>("select * from inbox where who='result' and name='活 J1'")!;
  const turn = await bench.turn("result", receipt.body, { name: receipt.name, followsUp: true });
  turn.mails = [receipt];
  turn.channel = receipt.channel;
  expect(await lab.use("ask_owner", options)).not.toContain("没做");
  const current = () => subjectsOf(bench.core).rows.find(row => row.subjectKey === "todo:1")!.pending[0];
  const question = current();
  const answer = () => bench.core.todos.answer(question.subjectKey, question.version, { choiceId: question.choices![0].id }, "手机");
  return { core, bench, turn, answer };
}

test("R26 问题出卡后原卡撤销或重排，旧选择不能写主人信，不能恢复原许可", async () => {
  const { core, answer } = await prepare();
  await lab.drag([1], "cancelled");
  expect(() => answer()).toThrow(/变了|失效/);
  expect(core.store.all("select * from inbox where key like 'answer/%'")).toHaveLength(0);
  expect(core.gate.open()).toHaveLength(0);
  expect(lab.jobs.size).toBe(1);
});

test("R26 选项、问题与原卡同版，双端只有一个答案，重启保留待办和原范围", async () => {
  const { core, bench, answer } = await prepare();
  await lab.use("tell_owner", { ...options, reply: "choose", text: "你想要哪一种？", choices: [...options.choices].reverse() });
  expect(core.store.all("select id from todos where next_kind='ask_owner'")).toHaveLength(1);
  answer();
  expect(() => answer()).toThrow();
  bench.swap({ packages: [issuesPackage({ dir: lab.dir, now: () => bench.clock.now(), home: () => "/home/me", own: () => undefined })] });
  await bench.reboot();
  const mails = bench.core.store.all<Mail>("select * from inbox where key like 'answer/%'");
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatchObject({ body: "CSV", todo: 1 });
  for (const text of ["Issue #1", "导出用哪种格式", "Excel", "不含推送"]) expect(mails[0].note).toContain(text);
  expect(bench.core.store.get("select next_kind from todos where id=1")?.next_kind).toBe("do_now");
  expect(bench.world.effects()).toHaveLength(0);
});

test("R26 同题取消后不复活，确实不同的选择不受影响", async () => {
  const { core, turn, answer } = await prepare();
  core.todos.save(1, { state: "stopped" }, turn);
  await lab.use("ask_owner", options);
  expect(() => answer()).toThrow();
  expect(core.store.all("select id from todos where state='open'")).toHaveLength(0);
  await lab.use("ask_owner", { ...options, text: "导出时间按哪个时区？", about: "时区", choices: ["北京时间", "UTC"] });
  expect(core.store.all("select id from todos where state='open' and next_kind='ask_owner'")).toHaveLength(1);
});

test("R26 失效的选择退出待确认，新批准和无关问题仍可操作，查看不触发同步", async () => {
  const { boundIssue } = await import("./ownerDecision.ts");
  const { core, bench } = await prepare();
  expect(boundIssue(core, 1, 1)).toBe(1);
  await lab.drag([1], "cancelled");
  const original = lab.pack().reportIssue;
  lab.pack().reportIssue = () => { throw new Error("读取绑定不能同步看板"); };
  try { expect(boundIssue(core, 1, 1)).toBeUndefined(); }
  finally { lab.pack().reportIssue = original; }
  const current = subjectsOf(core, [{ ref: "A888", text: "新的独立批准" }]);
  expect(current.counts.waiting).toBe(1);
  expect(current.rows.flatMap(row => row.pending)).toMatchObject([{ cardId: "A888" }]);
  const other = await bench.turn("other", "有个新问题");
  core.todos.save(undefined, { title: "时区", want: "选择时区", next: "ask_owner", next_step: "用哪个时区？", choices: ["UTC", "北京"] }, other);
  expect(subjectsOf(core).rows.flatMap(row => row.pending)).toMatchObject([{ subjectKey: "todo:2:question" }]);
});

test("R26 没有主题的两个项目分别决定，同一项目换入口、换选项顺序不重发", async () => {
  lab = await issueFixture(dirs);
  await lab.say("other");
  const choices = ["可以", "暂缓"];
  for (const project of ["A", "B"]) {
    const text = `项目 ${project} 的测试环境可以更新吗？`;
    await lab.use("ask_owner", { text, choices });
    await lab.use("tell_owner", { text, choices: [...choices].reverse(), reply: "choose" });
  }
  const { core } = lab.bench;
  const rows = core.store.all("select next_text from todos where state='open' and next_kind='ask_owner' order by id");
  expect(rows.map(row => row.next_text)).toEqual(["项目 A 的测试环境可以更新吗？", "项目 B 的测试环境可以更新吗？"]);
  expect(core.store.all("select id from conversation where how='proactive'")).toHaveLength(2);
});
