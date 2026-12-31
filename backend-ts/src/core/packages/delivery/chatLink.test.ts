import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { Mail } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
import { issuesPackage, type Board, type BoardDetail } from "../issues/issues.ts";
import { FAR, openShop, type Shop } from "./shopFixture.ts";

setDefaultTimeout(25_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });

const task = "把 home-update-1 合入 app-dev 并验证首页";
const check = "补验多语言首页，不要提交";
const save = { title: "官网首页", want: task, next: "wait_for", next_step: "等核验" };
async function open(far = false, readOnly = true, agent: "codex" | "claude" = "codex") {
  const x = shop = await openShop({ far, readOnly, agent, ai({ repo, n, ran }) {
    ran("npm run check");
    if (n > 1) return "验证通过\n没提交：只补验";
    repo.edit();
    return "提交：" + repo.commit("更新官网首页", "export.txt");
  } });
  const { b } = x, { core } = b;
  const pack = issuesPackage({ dir: join(x.dir, "issues"), now: () => b.clock.now(), home: name => x.nodes.homeOf(name), own: () => undefined });
  core.plug(pack);
  const board = () => (pack.page!.view() as Board).issues;
  const detail = () => pack.page!.show!("1") as BoardDetail;
  const use = async (name: string, args: object) => {
    const tool = buildTools(core).find(t => t.name === name)!;
    const result = await tool.execute("call", args as never, undefined, undefined, undefined as never);
    return (result.content[0] as { text: string }).text;
  };
  const project = { project: "~/repo", ...(far ? { machine: FAR } : {}) };
  const code = (words: string, extra = {}) => use("job_code", { ...project, task: words, ...extra });
  const finish = async () => { b.end(); await b.pass(6); };
  const receipt = async (id: number, end = false) => {
    const key = (end ? "change-result:" : "change:") + x.changes().forJob(id)!.attemptId;
    const mail = core.store.get<Mail>("select * from inbox where key=?", key)!;
    const turn = await b.turn("result", mail.body, { name: mail.name, followsUp: !!mail.follows_up, todo: mail.todo ?? undefined });
    turn.channel = mail.channel;
    turn.mails = [mail];
    return turn;
  };
  const start = async (withTodo = false) => {
    await b.turn("other", "海哥，我刚更新了主页，home-update-1 还没合到 app-dev，麻烦上 Dev", { name: "同事甲" });
    if (withTodo) await use("save_todo", save);
    await code(task);
    await finish();
    expect(board()).toHaveLength(0);
    expect(core.gate.approve(1, x.phone.id)).toBe(true);
    await b.pass(6);
    await x.done();
    expect(board()).toMatchObject([{ job: "J1", status: "doing" }]);
  };
  return { x, b, core, board, detail, use, code, finish, receipt, start, project };
}

for (const saved of [false, true]) test(`同事请求，${saved ? "建了待办但派活漏填" : "没有待办"}：原单待验时，回信里两次补验都不能另开`, async () => {
  const { x, b, core, start, receipt, code, use, board, project } = await open();
  await start(saved);
  expect(core.gate.row(1).todo).toBe(saved ? 1 : null);
  await receipt(1);
  expect(await code("前次没收到完整结果，补验首页")).toContain("J1");
  expect(await code("请单独逐条验证构建和法律页")).toContain("J1");
  expect(await use("job_code_look", { ...project, task: check })).toContain("J1");
  await b.pass(6);
  expect(core.store.all("select id from grants")).toHaveLength(1);
  expect(core.store.all("select id from jobs")).toHaveLength(1);
  expect(x.asks).toHaveLength(1);
  expect(board()).toHaveLength(1);
});

for (const far of [false, true]) test(`${far ? "执行机" : "本机"}没填任何编号，按回信续原会话，重复回信不能再派，第二次补验仍在原卡`, async () => {
  const { x, core, start, receipt, code, finish, board, detail } = await open(far);
  await start();
  await x.accept();
  await receipt(1, true);
  await code(check, { project: x.repo.path + "/" });
  await finish();
  await x.accept();
  expect(JSON.parse(core.gate.row(2).args).continue).toBe("J1");
  expect(x.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true, cwd: x.asks[0].cwd });
  await receipt(1, true);
  expect(await code("再查一次构建")).toContain("J2");
  await receipt(2, true);
  await code("再补验法律页，不要提交");
  await finish();
  await x.accept();
  expect(x.asks).toHaveLength(3);
  expect(x.asks[2].thread).toBe("原来的对话");
  expect(board()).toMatchObject([{ id: 1, job: "J3", status: "done" }]);
  expect(detail().runs.map(run => run.job)).toEqual(["J1", "J2", "J3"]);
});

test("主人从同一待办补充要求，不用重填编号。不能带回上次的上线授权", async () => {
  const { x, b, core, code, finish, board } = await open();
  const todo = b.todo(true, task);
  await b.turn("owner", "合入首页并发 Dev", { todo });
  await code(task, { then: "deploy" });
  await finish();
  expect((await x.accept("unknown", "上线版本还没核清")).phase).toBe("blocked");
  await b.turn("owner", check, { todo });
  await code(check);
  await finish();
  await x.accept();
  expect(JSON.parse(core.gate.row(2).args)).toMatchObject({ continue: "J1" });
  expect(x.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
  expect(x.asks[1].prompt).not.toContain("主人同意了这一次上线");
  expect(x.now()?.limit).toBe("local");
  expect(board()).toHaveLength(1);
});

test("新的主人请求和多个不同待办不猜关联，不靠同一项目、标题或正文里的任务号续聊", async () => {
  const { x, b, core, start, code, use, board, finish } = await open();
  await start(); await x.accept();
  await b.turn("owner", "另一个需求，也提到了 J1");
  await use("save_todo", save);
  await use("save_todo", { ...save, title: "另一个需求" });
  await code(task);
  await finish();
  await x.accept();
  expect(core.gate.row(2).todo).toBeNull();
  expect(x.asks[1].thread).toBeUndefined();
  expect(board()).toHaveLength(2);
});

test("回信不能偷偷换电脑、待办或作者，旧轮次回信不能接管补做中的任务", async () => {
  const { x, b, start, receipt, code, core } = await open();
  await start(true);
  x.judge("fail", "补上测试");
  await x.until(() => expect(x.now()?.jobRef).toBe("J2"));
  await x.accept();
  const old = core.store.get<Mail>("select * from inbox where key like 'change:%' order by id limit 1")!;
  const turn = await b.turn("result", old.body, { followsUp: true });
  turn.mails = [old]; turn.channel = old.channel;
  expect(await code(check)).toContain("没做");
  await receipt(2, true);
  expect(await code(check, { todo: "T" + b.todo(true, "另一个任务") })).toContain("没做");
  expect(await code(check, { project: x.dir })).toContain("没做");
  expect(await code(check, { agent: "claude" })).toContain("没做");
  expect(core.store.all("select id from grants")).toHaveLength(1);
  expect(x.asks).toHaveLength(2);
});

for (const far of [false, true]) test(`${far ? "远程" : "本地"}只读补验必须只读续接，不能打开新写会话`, async () => {
  const { x, start, receipt, use, board, project, finish } = await open(far);
  await start(); await x.accept();
  await receipt(1, true);
  await use("job_code_look", { ...project, task: check });
  await finish();
  await x.until(() => expect(x.asks).toHaveLength(2));
  expect(x.asks[1]).toMatchObject({ mode: "look", thread: "原来的对话", requireExistingSession: true });
  expect(x.asks[1].prompt).toContain("只查不改");
  expect(x.asks[1].prompt).toStartWith(check);
  expect(x.asks[1].prompt.length - check.length).toBeLessThan(45);
  expect(x.asks[1].prompt).not.toContain("只提交本次改动");
  expect(board()).toHaveLength(1);
});

test("无法保证只读时不接回带写权限的会话，也不另起炉灶", async () => {
  const { x, start, receipt, use, project } = await open(false, false);
  await start(); await x.accept();
  await receipt(1, true);
  expect(await use("job_code_look", { ...project, task: check })).toContain("只读");
  expect(x.asks).toHaveLength(1);
});

test("新来信不能借用之前的会话，已停止的待办不能靠补验重启", async () => {
  const { x, start, b, receipt, code, use, project } = await open();
  await start(true); await x.accept();
  await b.turn("other", "也帮我看看这个项目", { name: "同事乙" });
  await use("job_code_look", { ...project, task: check, todo: "T1" });
  await x.until(() => expect(x.asks).toHaveLength(2));
  expect(x.asks[1].thread).toBeUndefined();
  b.core.todos.stop(1);
  await receipt(1, true);
  expect(await code(check)).toContain("停");
  expect(await use("job_code_look", { ...project, task: check })).toContain("停");
  expect(x.asks).toHaveLength(2);
});

test("拿不到原会话时不新开，不能用补验把同一次发布再发一遍", async () => {
  const { x, b, core, code, finish, receipt } = await open();
  await b.turn("owner", "合并并上 Dev");
  await code(task, { then: "deploy" });
  await finish();
  await x.accept("unknown", "没有核实到版本");
  await receipt(1, true);
  expect(await code(task, { then: "deploy" })).toContain("没做");
  core.store.run("update delivery_attempts set receipt_json=json_remove(receipt_json,'$.thread')");
  expect(await code(check)).toContain("没做");
  expect(core.store.all("select id from grants")).toHaveLength(1);
  expect(x.asks).toHaveLength(1);
});

test("只读补验回信仍能找到同一单，没有待办也不会丢掉原会话", async () => {
  const { x, start, receipt, b, use, project, finish, board } = await open();
  await start(); await x.accept();
  await receipt(1, true);
  await use("job_code_look", { ...project, task: check });
  await finish();
  await x.until(() => expect(b.core.jobs.row(2).state).toBe("done"));
  const mail = b.core.store.get<Mail>("select * from inbox where who='result' and channel='code_look'")!;
  const turn = await b.turn("result", mail.body, { followsUp: !!mail.follows_up });
  turn.mails = [mail]; turn.channel = mail.channel;
  await use("job_code_look", { ...project, task: "补验法律页" });
  await finish();
  expect(x.asks[2]).toMatchObject({ mode: "look", thread: "原来的对话", requireExistingSession: true });
  expect(board()).toHaveLength(1);
});

test("执行机上的待办只写项目也回原机，条件单审批前固定续接编号", async () => {
  const { x, b, start, finish, use, core } = await open(true);
  await start(true); await x.accept();
  await b.turn("owner", "等首页上线再补验", { todo: 1 });
  await use("job_code", { project: "~/repo", task: check, condition: "首页已上线" });
  await finish();
  expect(JSON.parse(core.gate.row(2).args)).toMatchObject({ machine: FAR, continue: "J1" });
  expect(x.asks).toHaveLength(1);
});

test("发布回信中登记条件也不能重复发", async () => {
  const { x, b, code, finish, receipt, core } = await open();
  await b.turn("owner", "合并并上 Dev");
  await code(task, { then: "deploy" });
  await finish(); await x.accept("unknown", "缺版本证据");
  await receipt(1, true);
  expect(await code(task, { then: "deploy", condition: "构建完成" })).toContain("没做");
  expect(core.store.all("select id from grants")).toHaveLength(1);
});

test("Claude 接手同一待办的聊天补验必须严格接回原会话", async () => {
  const { x, start, code, receipt, finish } = await open(false, false, "claude");
  await start(); await x.accept();
  await receipt(1, true);
  await code(check); await finish(); await x.accept();
  expect(x.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
});

test("主人新回合明确点名原任务只读补验，不凭外来消息里的编号续聊", async () => {
  const { x, b, start, use, finish, board } = await open();
  await start(); await x.accept();
  await b.turn("other", "接着 J1 看一下");
  expect(await use("job_code_look", { task: check, project: "~/repo", continue: "J1" })).toContain("没做");
  await b.turn("owner", "接着那次合并再核对首页");
  await use("job_code_look", { task: check, continue: "J1" });
  await finish();
  expect(x.asks).toHaveLength(2);
  expect(x.asks[1]).toMatchObject({ mode: "look", thread: "原来的对话", requireExistingSession: true });
  expect(board()).toHaveLength(1);
});
