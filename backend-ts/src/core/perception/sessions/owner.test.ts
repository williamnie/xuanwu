import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bench, type Bench } from "../../exam/bench.ts";
import { openEar, type Heard } from "../../packages/remote/ear.ts";
import { sessionsPackage } from "../../packages/sessions.ts";
import { remotePackage } from "../../packages/remote/remote.ts";
import { subjectsOf } from "../../subjects.ts";

let fixture: Bench | undefined;
afterEach(() => { fixture?.dispose(); fixture = undefined; });

async function setup() {
  const b = fixture = await bench(), now = () => b.clock.now();
  const row = { agent: "codex", id: "same", cwd: "/app", host: "机器", project: "报表", branch: "main", title: "导出报表",
    request: "帮我导出报表", said: "没有格式就无法导出，请选 CSV 还是 Excel？", promptAt: now() + 500, stopAt: now() + 1000, ended: false, busy: false };
  const rows: Heard[] = [row], other: Heard[] = [], sent: string[] = [];
  let calls = 0;
  function plug() {
    const pack = remotePackage({ dir: join(b.dir, "remote"), now, judge: async () => { calls++; return true; },
      sites: () => [rows, other].map((items, n) => ({ name: "机器", id: "node" + n, async ask(q) {
        if (q.do === "list") return structuredClone(items);
        if (q.do === "send" || q.do === "approve") sent.push(q.do);
        return null;
      } })) });
    b.core.plug(pack);
    return pack;
  }
  let remote = plug();
  const refresh = async () => { await remote.page!.show!(""); await Bun.sleep(1); };
  async function advance(request: string, said: string) {
    Object.assign(row, { title: "标题又更新了", request, said, promptAt: now() + 500, stopAt: now() + 1000 });
    b.clock.set(now() + 180_000);
    await refresh();
  }
  b.clock.set(now() + 180_000);
  return { b, rows, row, other, sent, refresh, advance, now, calls: () => calls,
    reboot: async () => { await b.reboot(); remote = plug(); await refresh(); },
    pending: () => subjectsOf(b.core).rows.flatMap(one => one.pending),
    page: () => remote.page!.view() as { asking: number; sessionMarks: unknown[] },
    cards: () => remote.phone!.cards(time => new Date(time).toISOString()) };
}

test("R31 帮手连续误判二十次，普通编程对话无催办；只有仍待选择的阻塞才出一张卡", async () => {
  const x = await setup();
  x.rows.length = 0;
  for (let i = 0; i < 20; i++) {
    const [request, said] = [
      ["你好", "还有什么需要我帮忙的吗？"], ["检查导出", "已检查完，需要我顺便改成 Excel 吗？"],
      ["我已经自己处理了，不必再做", "是否要确认格式？"], ["只读评审，不要改代码", "发现缺陷，要我现在修吗？"],
      ["查日志", "测试失败，退出码 1。"],
    ][i % 5];
    x.rows.push({ ...x.row, id: "normal-" + i, request, said });
  }
  await x.refresh();
  expect(x.pending()).toHaveLength(0);
  expect(x.page().asking).toBe(0);
  expect(x.b.core.store.all("select * from todos")).toHaveLength(0);
  expect(x.b.core.store.all("select * from inbox")).toHaveLength(0);
  x.rows.push(x.row);
  await x.refresh();
  const [decision] = x.pending();
  expect(x.pending()).toHaveLength(1);
  expect(decision.subjectKey).toMatch(/^card:agent_session:session:[0-9a-f]{64}$/);
  expect(decision.question).toContain("无法导出");
  expect(decision.question).toContain("CSV 还是 Excel");
  expect(x.sent).toEqual([]);
});

for (const reason of ["handled", "unneeded", "notMine", "delegate"] as const) {
  test("R32 纠正按原责任保存，重启和换轮不能复活，独立委托重新判断 " + reason, async () => {
    const x = await setup();
    await x.refresh();
    const [{ subjectKey, version }] = x.pending();
    const saved = x.b.core.snoozes.correctSession(subjectKey, version, reason);
    expect(saved.reason).toBe(reason);
    expect(() => x.b.core.snoozes.correctSession(subjectKey, version, reason)).toThrow();
    await x.reboot();
    expect(x.pending()).toEqual([]);
    await x.advance("现在进展如何？", "导出缺少格式，请选 CSV 还是 Excel？");
    expect(x.pending()).toEqual([]);
    expect(x.page()).toMatchObject({ asking: 0, sessionMarks: [] });
    expect(x.cards()).toEqual([]);
    const todos = x.b.core.store.all("select id,who from todos");
    expect(todos).toEqual(reason === "delegate" ? [{ id: saved.todoId, who: "agent" }] : []);
    expect(x.b.core.store.all("select * from inbox where who='self' and todo is not null")).toHaveLength(todos.length);
    // 新一轮常常先收到开工 hook，停下后才有这轮提问。
    Object.assign(x.row, { busy: true, request: "", promptAt: x.now() + 500 });
    await x.refresh();
    x.row.busy = false;
    await x.advance("另一件事，帮我发布博客到测试环境", "没有目标区域就无法发布，请选美国还是欧洲？");
    expect(x.pending()).toHaveLength(1);
    expect(x.sent).toEqual([]);
    expect(x.b.core.store.all("select * from grants")).toEqual([]);
  });
}

test("R18/R32 忽略跨轮隔离同名机器，撤销不补发旧提醒，错版和审批不允许纠正", async () => {
  const x = await setup();
  await x.refresh();
  const [{ subjectKey, version }] = x.pending();
  const saved = x.b.core.snoozes.correctSession(subjectKey, version, "ignore");
  x.other.push({ ...x.row });
  await x.advance("另一个任务，给同事发报告", "没有地址就发不了，请提供收件地址。");
  await x.reboot();
  expect(x.pending().map(p => p.subjectKey)).toHaveLength(1);
  expect(x.pending()[0].subjectKey).not.toBe(subjectKey);
  expect(x.b.core.snoozes.sessionCorrections()).toContainEqual(saved);
  expect(() => x.b.core.snoozes.correctSession(subjectKey, version, "undo")).toThrow();
  x.b.core.snoozes.correctSession(subjectKey, saved.version, "undo");
  await x.refresh();
  expect(x.pending()).toHaveLength(1);
  await x.advance("请改为发给设计组", "地址还缺，发不了，请提供收件地址。");
  expect(x.pending()).toHaveLength(2);
  expect(x.b.core.snoozes.sessionCorrections()).toEqual([]);
  x.b.core.gate.request("deploy_production", { project: "export", version: "1" }, await x.b.turn("other", "上线"));
  const card = x.pending().find(p => p.subjectKey.startsWith("action:"))!;
  expect(() => x.b.core.snoozes.correctSession(card.subjectKey, card.version, "handled")).toThrow();
  expect(x.b.state(x.b.core.gate.open()[0].id)).toBe("card");
  expect(x.sent).toEqual([]);
});

test("R32 稍后对同一责任跨轮有效，到期按最新状态恢复", async () => {
  const x = await setup();
  await x.refresh();
  const [{ subjectKey, version }] = x.pending();
  x.b.core.snoozes.change(subjectKey, version, x.now() + 300_000);
  await x.advance("还有多久？", "请确认导出格式，CSV 还是 Excel？");
  expect(x.pending()).toEqual([]);
  expect(x.page().asking).toBe(0);
  x.b.clock.set(x.now() + 121_000);
  x.b.core.snoozes.tick();
  expect(x.pending()).toHaveLength(1);
  expect(x.pending()[0].question).toContain("确认导出格式");
});

test("R18 本人会话增量读取，半行不消费，轮换时不沿用原有归属，重启只留下索引", async () => {
  const b = fixture = await bench(), home = b.dir, cwd = join(home, "repo"), now = () => b.clock.now();
  const id = "01a2a1c7-87c5-7e23-b056-43fb3a0ced27";
  const file = join(home, ".codex/sessions/2026/12/22/rollout-" + id + ".jsonl");
  const hook = join(home, ".xuanwu/agent-hooks/state-codex-" + id + ".json");
  for (const dir of [dirname(file), dirname(hook), cwd]) mkdirSync(dir, { recursive: true });
  const at = now(), iso = (delta: number) => new Date(at + delta).toISOString();
  const meta = (source: string) => JSON.stringify({ type: "session_meta", payload: { source, id, cwd } }) + "\n";
  const line = (role: string, text: string, delta: number) => JSON.stringify({ type: "response_item", timestamp: iso(delta),
    payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }) + "\n";
  const request = line("user", "修复红色按钮", 5), reply = line("assistant", "已经修好了", 100);
  const state = () => writeFileSync(hook, JSON.stringify({ session_id: id, cwd, prompt_at: iso(5), stop_at: iso(100) }));
  const rules = { block: [] as string[] };
  const ear = openEar({ home, now, rules: () => rules });
  const remote = () => remotePackage({ dir: join(home, "remote"), now, sites: () => [{ id: "local", name: "机器", ask: ear.ask }] });
  let pack = remote();
  b.core.plug(pack);
  state();
  writeFileSync(file, meta("cli") + request + reply.slice(0, -3));
  b.clock.set(at + 180_000);
  const refresh = async () => (await pack.page!.show!("") as { sessions: { subject_key: string }[] }).sessions;
  const [entry] = await refresh();
  const { sessionHistory } = await import("./bridge.ts");
  const history = () => sessionHistory(b.core, entry.subject_key)!;
  expect(history().gap).toBe(true);
  expect(history().events.map(e => e.kind)).toEqual(["request"]);
  appendFileSync(file, reply.slice(-3));
  await refresh();
  expect(history().gap).toBe(false);
  expect(history().events.map(e => e.kind)).toEqual(["request", "completed"]);
  await b.reboot();
  pack = remote();
  b.core.plug(pack);
  await refresh();
  expect(history().events).toHaveLength(2);
  const sessions = sessionsPackage({ home, now, rules: () => rules });
  // 节点会给工具套一层转发，调用时保留原函数、替换包对象。
  b.core.plug({ ...sessions });
  const read = await b.core.actions.get("look_sessions")!.run({ session: id }, "", undefined, b.core.journal.log({}));
  expect(read.text).toContain("会话索引");
  expect(read.text).toContain("已答复");
  expect(await Bun.file(join(home, "remote/book.json")).text()).not.toMatch(/修复红色按钮|已经修好了/);
  expect(pack.page!.view()).toMatchObject({ sessionMarks: [[entry.subject_key, at + 100]] });
  renameSync(file, file + ".old");
  writeFileSync(file, meta("exec") + request + reply);
  expect(await refresh()).toEqual([]);
  expect(history()).toBeUndefined();
  writeFileSync(file, meta("cli") + request + reply);
  expect(await refresh()).toHaveLength(1);
  rules.block.push(file);
  expect(await refresh()).toEqual([]);
});

test("R31 真实分拣入口只把候选交给主脑复看，复看否决不弹卡，重启不重新判断", async () => {
  const { attentionModel } = await import("../../packages/remote/attentionModel.ts");
  const { fauxBrain } = await import("../../exam/faux.ts");
  const { fauxAssistantMessage: answer } = await import("@earendil-works/pi-ai");
  const sorter = await fauxBrain([answer('{"needsOwner":true}')], "session-sort");
  const main = await fauxBrain([answer('{"needsOwner":false}')], "session-recheck");
  const b = fixture = await bench({ brain: main.brain }), now = () => b.clock.now(), at = now();
  const plug = () => {
    const pack = remotePackage({ dir: join(b.dir, "remote"), now, judge: attentionModel(sorter.brain),
      sites: () => [{ id: "desk", name: "本人", ask: async q => q.do === "list" ? [{
        agent: "codex", id: "1", cwd: "/demo", project: "报表", branch: "main", host: "本机", title: "模拟数据",
        request: "只演示用户能看到的文案", said: "无法导出，请选 CSV 还是 Excel？", promptAt: at + 1, stopAt: at + 2, ended: false,
      }] : null }] });
    b.core.plug(pack);
    return pack;
  };
  const pack = plug();
  b.clock.set(at + 180_000);
  await pack.page!.show!("");
  await Bun.sleep(20);
  expect([sorter.left(), main.left()]).toEqual([0, 0]);
  expect(subjectsOf(b.core).counts.waiting).toBe(0);
  await b.reboot();
  await plug().page!.show!("");
  expect(subjectsOf(b.core).counts.waiting).toBe(0);
});

test("R32 撤销委托隐藏后原跟进保留，后续真实阻塞能再提示", async () => {
  const x = await setup();
  await x.refresh();
  const [{ subjectKey, version }] = x.pending();
  const saved = x.b.core.snoozes.correctSession(subjectKey, version, "delegate");
  x.b.core.snoozes.correctSession(subjectKey, saved.version, "undo");
  expect(x.b.core.store.get("select state from todos where id=?", saved.todoId!)?.state).toBe("open");
  await x.advance("现在进度如何", "还缺你的邮件地址，必须提供才能发出。");
  expect(x.pending()).toHaveLength(1);
});

test("R31 可选建议和真实阻塞在同一条，候选必须交主脑复核，单独的可选建议不弹卡", async () => {
  const x = await setup();
  await x.advance("生成报表", "请确认导出 CSV 还是 Excel，才能继续。顺便可以加上图表。");
  expect(x.pending()).toHaveLength(1);
  await x.advance("另一件事，帮我整理目录", "已处理完。顺便要我优化一下吗？");
  expect(x.pending()).toHaveLength(0);
  const { reviewSession, bindSessionPerception } = await import("./bridge.ts");
  const pack = { id: "remote", actions: [] };
  bindSessionPerception(pack, x.b.core);
  const inputs: string[] = [];
  const judge = Object.assign(async () => true, { verify: () => async (_request: string, reply: string) => {
    inputs.push(reply);
    return reply.includes("分支");
  } });
  for (const reply of ["我在等你给出具体分支名。", "请确认提交到哪个分支。另一个可选优化是整理目录。", "可选优化是整理目录。"]) {
    const needed = await reviewSession(pack, undefined, { at: x.now(), key: "session:" + "f".repeat(64), request: "检查进度", reply }, judge, new AbortController().signal);
    expect(needed).toBe(reply.includes("分支"));
  }
  expect(inputs).toHaveLength(3);
  expect(x.sent).toEqual([]);
});

test("R31 同一回复中的实质阻塞不能被顺便提议吞掉；普通礼貌收尾不应覆盖一次独立决定", async () => {
  const x = await setup();
  x.rows.splice(0,x.rows.length,...Array.from({ length:20 },(_,i) => ({
    ...x.row, id: "quiet-"+i, said: i % 2 ? "本次检查已完成。有需要我再补测试？" : "我可以继续做其他改进，你觉得呢？",
  })));
  await x.refresh();
  expect(x.pending()).toHaveLength(0);
  expect(x.b.core.store.all("select id from todos")).toHaveLength(0);
  x.rows.push({ ...x.row, said:"导出已卡住，需要你决定选 CSV 还是 Excel。如果你需要我也可以顺便补测试。" });
  await x.refresh();
  expect(x.pending()).toHaveLength(1);
  expect(x.pending()[0].question).toContain("CSV 还是 Excel");
  expect(x.sent).toHaveLength(0);
  await x.refresh();
  expect(x.pending()).toHaveLength(1);
});
