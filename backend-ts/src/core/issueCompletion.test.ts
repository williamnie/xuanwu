import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { bench, type Bench } from "./exam/bench.ts";
import { IssueCompletion } from "./issueCompletion.ts";
import { fakeHandover } from "./packages/delivery/handoverFixture.ts";
import { verifyFinishedRelease } from "./packages/delivery/finishedRelease.ts";
import { issuesPackage, type BoardDetail } from "./packages/issues/issues.ts";
import { reportFacts } from "./packages/delivery/reportFacts.ts";

const start = "2e24236b60c75d8908440439ac3b16a26a82816f", source = "22c918db5400aaabbccb0a6c1a0d7f3f1f560681";
const seo = "0f1c0909d9d1d7563320d899f369706dc0eebd89", blogs = "063d6ce57d7dcf96b38b85e578a0e65a44658946";
const published = "f66b867f25cc6f106c2c32eaf8f4d2a180bc3352";
const repo = { root: "/website", gitDir: "/website/.git", commonDir: "/website/.git", branch: "refs/heads/app-dev", objectFormat: "sha1" as const };
const origin = "https://git.example.test/movo/movo-website", address = origin + ".git";
const url = (id: number) => origin + "/-/jobs/" + id;
const seoTask = "将 Language-schema " + source + " 合入 app-dev，补上德语收录，部署到 DEV。排查 /tmp/test-run-42 的两项异常";
const blogTask = "将 newblog " + blogs + " 合入 app-dev，验证四篇博客和排序，部署到 DEV";
let world: Bench;
afterEach(() => world?.dispose());

async function fixture() {
  const remote = { key: "remote", address, head: published };
  const history = [start, source, seo, blogs, published];
  const never = (): never => { throw Error("不准派活或重新发布"); };
  world = await bench({ changes: {
    changeTarget: never, inspectTarget: never, changeRemote: async () => remote,
    changeHandover: async (_, fields) => fakeHandover(repo, history.map(oid => ({ oid, paths: ["blog.html"] })), fields),
  } });
  const { core, clock, dir } = world, { store } = core;
  const board = issuesPackage({ dir, now: () => clock.now(), home: () => dir, own: () => undefined });
  core.plug(board);
  const detail = (id: number) => board.page!.show!(String(id)) as BoardDetail;
  const seq = (id: number) => {
    const db = new Database(join(dir, "issues.db"));
    db.run("delete from sqlite_sequence where name='issues'");
    db.run("insert into sqlite_sequence(name,seq) values ('issues',?)", [id]);
    db.close();
  };
  const at = clock.now() - 86400000;
  function add(job: number, original: string, head: string, result: string, commit?: string) {
    const created = at + job * 60_000;
    const link = { delivery_id: "delivery-" + job, rev: 1, attempt_id: "attempt-" + job, candidate_id: "candidate-" + job };
    const input = { original, task: original, source: "chat", limit: "deploy", dispatch: "deploy", act: "A" + job,
      target: { nodeId: "local", cwd: repo.root }, args: {}, from: { byOwner: true }, ...(job === 98 ? { resume: { jobRef: "J97" } } : {}) };
    const before = { ...repo, head, hasRemote: true, remoteKey: remote.key, remoteAddress: address };
    const verdict = { items: [{ requirementId: "r1", verdict: commit ? "pass" : "fail", reason: result }] };
    const candidate = { ...before, head: commit ?? head, paths: [], commits: commit ? [{ oid: commit, subject: "合入", paths: ["index.html"] }] : [] };
    store.insert("jobs", { id: job, kind: "code", task: original, by_owner: 1, state: "failed", result, started_at: created, ended_at: created + 500 });
    store.insert("deliveries", { ...link, job_id: job, source_key: "change:chat:A" + job, kind: "change", phase: "blocked", version: 5,
      request_json: JSON.stringify(input), outcome_json: JSON.stringify(verdict), reason: result, created_at: created, updated_at: created + 1000 });
    store.insert("delivery_attempts", { ...link, job_ref: "J" + job, node_id: "local", state: "done", created_at: created, updated_at: created + 500,
      baseline_json: JSON.stringify(before), receipt_json: JSON.stringify({ ok: job !== 98, agent: "codex", thread: "session-" + job,
        said: commit ? "回归和线上检查通过，" + url(1288109) + "\n提交：" + commit : "未完成，未发布\n没提交：检查中断" }) });
    store.insert("delivery_candidates", { ...link, snapshot_json: JSON.stringify(candidate), created_at: created + 500 });
    board.page!.view();
  }
  seq(39);
  add(98, seoTask, start, "原会话被占用");
  add(99, "新会话接手，" + seoTask, start, "没有核实到上线版本", seo);
  seq(42);
  add(108, blogTask, seo, "缺 PyYAML，未发布");
  const reads: number[] = [];
  const state = { result: "已部署 DEV，测试通过。" + url(1288718) + "\n提交：" + published, success: true,
    continued: true, tested: false, wait: Promise.resolve() };
  const follow = new IssueCompletion(core, {
    session: async ({ thread }) => thread !== "session-108" ? undefined : { at: clock.now() - 5, turns: [
      { at: clock.now() - 100, text: state.result, continued: state.continued, ...(state.tested ? { tested: true as const } : {}) },
      { at: clock.now() - 5, text: "已通知孟浩验收" }] },
    release: input => verifyFinishedRelease(input, async () => {
      await state.wait;
      const id = Number(input.jobUrl.split("/").at(-1));
      reads.push(id);
      return JSON.stringify({ id, name: "deploy_aws_dev", stage: "deploy", ref: "app-dev", status: state.success ? "success" : "failed",
        web_url: url(id), finished_at: new Date(clock.now() - 200).toISOString(), commit: { id: id === 1288109 ? seo : published } });
    }),
  });
  const counts = () => ["jobs", "grants", "inbox"].map(table => store.get("select count(*) n from " + table)!.n);
  return { follow, core, store, detail, board, counts, state, reads, remote, history };
}

test("昨天三单：#41 补验部署，#40 对应后续接手，#43 取原会话里人工发布的那一轮；不重派", async () => {
  const { follow, core, detail, counts, reads } = await fixture();
  const before = counts();
  await Promise.all([follow.scan(), follow.scan()]);
  for (const [id, job, original, proof] of [[40, 98, "原会话被占用", "1288109"], [41, 99, "没有核实到上线版本", "1288109"], [43, 108, "缺 PyYAML", "1288718"]] as const) {
    const d = detail(id);
    expect(d.issue.status).toBe("done");
    expect(d.result).toContain(proof);
    expect(d.result).toContain(original);
    expect(d.history.at(-1)?.text).toContain(proof);
    expect(d.runs).toEqual([expect.objectContaining({ job: "J" + job, state: "failed" })]);
    expect(await reportFacts(core, "J" + job)).toContain(proof);
  }
  expect(detail(40).issue.note).toContain("#41");
  expect(detail(43).issue.note).toContain("接手");
  expect(detail(43).result).toContain(published);
  expect(detail(41).result).toContain(seo);
  const history = detail(43).history;
  await follow.scan();
  expect(detail(43).history).toEqual(history);
  expect(reads.sort()).toEqual([1288109, 1288718]);
  expect(counts()).toEqual(before);
});

test("同项目和分支不够，错来源、不成功的作业、未提交的原始报告都不能结单", async () => {
  const x = await fixture();
  x.history.splice(1, 1);
  x.state.success = false;
  await x.follow.scan();
  for (const id of [40, 41, 43]) expect(x.detail(id).issue.status).toBe("needs_user");
  x.state.success = true;
  x.state.result = "未发布 " + url(1288718) + "\n没提交：仍然失败";
  await x.follow.scan();
  for (const id of [40, 41, 43]) expect(x.detail(id).issue.status).toBe("needs_user");
});

test("读证据期间任务被撤回、内容变化或交付换版，不覆盖新决定", async () => {
  const x = await fixture();
  const pause = Promise.withResolvers<void>();
  x.state.wait = pause.promise;
  const done = x.follow.scan();
  await Bun.sleep(10);
  await x.board.page!.press({ act: "move", issues: [43], to: "triage" });
  x.store.run("update deliveries set version=version+1 where job_id=99");
  pause.resolve();
  await done;
  expect(x.detail(43).issue.status).toBe("triage");
  expect(x.detail(41).issue.status).toBe("needs_user");
  expect(x.detail(40).issue.status).toBe("needs_user");
});

test("明确结单的原话无需模型和部署凭证，三张都写人工确认并保留失败，不造验收或新任务", async () => {
  const { core, detail, counts } = await fixture();
  const before = counts();
  const say = () => core.ownerSays("40,41,43我都手动处理完成了，改成完成态吧", "网页");
  say();
  await core.idle();
  for (const id of [40, 41, 43]) {
    expect(detail(id).issue.status).toBe("done");
    expect(detail(id).result).toContain("主人确认");
    expect(detail(id).result).not.toContain("部署成功");
    expect(detail(id).runs[0].state).toBe("failed");
  }
  expect(core.store.all("select id from conversation where how='reply'")).toHaveLength(1);
  const history = detail(43).history;
  say();
  await core.idle();
  expect(detail(43).history).toEqual(history);
  expect(counts().slice(0, 2)).toEqual(before.slice(0, 2));
  expect(core.options.brain.failures).toBe(0);
});

test("批量里有未确认停下的执行或不存在的编号，整批不改", async () => {
  const { store, detail, core } = await fixture();
  store.run("update deliveries set phase='unknown' where job_id=108");
  for (const text of ["把 #40、#43 改成完成", "把 #41、#46 改为完成"]) {
    core.ownerSays(text, "网页");
    await core.idle();
  }
  for (const id of [40, 41, 43]) expect(detail(id).issue.status).toBe("needs_user");
});

test("即便同源同分支也不能混用不同故障的接手记录，同一会话换了需求不结单", async () => {
  const x = await fixture();
  x.store.run("update deliveries set request_json=replace(request_json,'/tmp/test-run-42','/tmp/other-log') where job_id=98");
  x.state.continued = false;
  await x.follow.scan();
  expect(x.detail(40).issue.status).toBe("needs_user");
  expect(x.detail(41).issue.status).toBe("done");
  expect(x.detail(43).issue.status).toBe("needs_user");
});

test("本地接手改代码须有本轮测试、当前提交和原任务的依据", async () => {
  const x = await fixture();
  x.store.run(`update deliveries set request_json=json_set(request_json,'$.dispatch','local','$.limit','commit',
    '$.original','调整博客列表排序') where job_id=108`);
  x.state.result = "排序已改好，测试通过。\n提交：" + published;
  await x.follow.scan();
  expect(x.detail(43).issue.status).toBe("needs_user");
  x.state.tested = true;
  await x.follow.scan();
  expect(x.detail(43).issue.status).toBe("done");
  expect(x.detail(43).issue.note).not.toContain("部署");
});

test("主脑额度暂停或正在处理别的事时明确结单仍可用", async () => {
  const { core, detail } = await fixture();
  core.options.brain.quotaPaused = () => true;
  core.ownerSays("把 #43 标记为已完成", "网页");
  expect(detail(43).issue.status).toBe("done");
  expect(detail(40).issue.status).toBe("needs_user");
});

const waiting = async (core: Bench["core"]) => {
  core.gate.request("send_message", { to: "小林", text: "明天上午十点开会" }, await world.turn("owner", "给小林发：明天上午十点开会"));
  world.end();
  return core.store.get("select id from grants order by id desc")!.id as number;
};

test("说一句结单，不耽误正在倒数的另一件事", async () => {
  const { core, detail } = await fixture();
  const id = await waiting(core);
  expect(world.state(id)).toBe("counting");
  core.ownerSays("#43 已完成", "网页");
  expect(detail(43).issue.status).toBe("done");
  expect(core.gate.row(id).held).toBe(0);
  await world.pass(11);
  expect(world.state(id)).toBe("done");
  expect(world.world.effects()).toHaveLength(1);
});

test("之前就按住的不因结单放开；还有没读的话、说的不是结单，照旧按住", async () => {
  const { core, detail } = await fixture();
  const id = await waiting(core);
  core.gate.ownerSpoke();
  core.ownerSays("#43 已完成", "网页");
  expect(core.gate.row(id).held).toBe(1);
  await world.pass(11);
  expect(world.world.effects()).toHaveLength(0);

  const next = await waiting(core);
  core.gate.release(next, await world.turn("owner", "发吧"));
  world.end();
  core.inbox.put({ who: "owner", name: "主人", channel: "手机", body: "等一下，时间可能要改" });
  core.ownerSays("#41 已完成", "网页");
  expect(detail(41).issue.status).toBe("done");
  await world.pass(11);
  expect(world.world.effects()).toHaveLength(0);
  expect(core.gate.row(next).held).toBe(1);
});

test("普通的话照旧先按住倒数", async () => {
  const { core } = await fixture();
  const id = await waiting(core);
  core.ownerSays("40、43 完成了", "网页");
  expect(core.gate.row(id).held).toBe(1);
});

function link(x: Awaited<ReturnType<typeof fixture>>, job: number, fields: Record<string, unknown> = {}) {
  const id = world.todo(true, "官网更新");
  for (const [key, value] of Object.entries(fields)) x.store.run(`update todos set ${key}=? where id=?`, value as string, id);
  x.store.run("update deliveries set request_json=json_set(request_json,'$.from.todo',?) where job_id=?", id, job);
  return id;
}
const letters = (x: Awaited<ReturnType<typeof fixture>>) => x.store.all("select * from inbox where who='result' order by id");

test("人工和程序结单都把结果送到关联的待办，同一次只送一封，待办还由玄武看过再收", async () => {
  const x = await fixture();
  const chat = link(x, 108), checked = link(x, 99);
  x.core.ownerSays("#43 已完成", "网页");
  expect(letters(x)).toMatchObject([{ todo: chat, follows_up: 0 }]);
  expect(letters(x)[0].body).toContain("#43");
  expect(letters(x)[0].body).toContain("主人确认");
  x.core.ownerSays("#43 已完成", "网页");
  expect(letters(x)).toHaveLength(1);
  await x.follow.scan();
  expect(x.detail(41).issue.status).toBe("done");
  expect(letters(x).filter(one => one.todo === checked)).toHaveLength(1);
  expect(letters(x).find(one => one.todo === checked)!.body).toContain("1288109");
  await x.follow.scan();
  expect(letters(x)).toHaveLength(2);
  expect(x.store.get("select state from todos where id=?", chat)!.state).toBe("open");
});

test("一起结的两张属于同一件待办，合成一封", async () => {
  const x = await fixture();
  const id = link(x, 108);
  x.store.run("update deliveries set request_json=json_set(request_json,'$.from.todo',?) where job_id=99", id);
  x.core.ownerSays("#41、#43 已完成", "网页");
  expect(letters(x)).toHaveLength(1);
  for (const ref of ["#41", "#43"]) expect(letters(x)[0].body).toContain(ref);
});

test("没有关联、已经停了或办完、主人自己的、专门流程管的待办，都不送信也不动", async () => {
  for (const fields of [undefined, { state: "stopped" }, { state: "done" }, { who: "owner" }, { watch_mode: "once" }, { session_task: "{}" }]) {
    const x = await fixture();
    const id = fields && link(x, 108, fields), before = id && x.store.get("select * from todos where id=?", id);
    x.core.ownerSays("#43 已完成", "网页");
    expect(x.detail(43).issue.status).toBe("done");
    expect(letters(x), JSON.stringify(fields)).toHaveLength(0);
    if (id) expect(x.store.get("select * from todos where id=?", id!)).toEqual(before as never);
    world.dispose();
  }
});

test("结果信存不下时整次都不改，看板和交付不会一个改了一个没改", async () => {
  const x = await fixture(), todo = link(x, 108);
  const seen = () => JSON.stringify([x.detail(43), x.store.get("select * from deliveries where job_id=108"), x.store.get("select * from todos where id=?", todo), x.store.all("select * from journal where kind='mark'")]);
  const before = seen();
  x.store.run("create trigger refuse_result before insert on inbox when new.who='result' begin select raise(abort,'test failure'); end");
  x.core.ownerSays("#43 已完成", "网页");
  expect(x.store.get("select text from conversation where how='reply' order by id desc")!.text).toContain("这次没有改动看板");
  expect(seen()).toBe(before);
  x.store.run("drop trigger refuse_result");
  x.core.ownerSays("#43 已完成", "网页");
  expect(x.detail(43).issue.status).toBe("done");
  expect(letters(x)).toHaveLength(1);
});

test("看板那边没存成，结果信也不留", async () => {
  const x = await fixture();
  link(x, 108);
  x.board.concludeIssues = () => { throw Error("看板写不进去"); };
  x.core.ownerSays("#43 已完成", "网页");
  expect(letters(x)).toHaveLength(0);
  expect(x.store.get("select phase from deliveries where job_id=108")!.phase).toBe("blocked");
});

test("收尾的信不带主人的授权：能收待办，要改东西得另外点头", async () => {
  const x = await fixture(), todo = link(x, 108);
  x.core.ownerSays("#43 已完成", "网页");
  await x.core.idle();
  const [mail] = letters(x);
  const turn = await world.turn("result", String(mail.body), { followsUp: !!mail.follows_up, todo });
  x.core.gate.request("deploy_test", { project: "项目甲", version: "1.2.3" }, turn);
  expect(x.store.get("select state from grants order by id desc")!.state).toBe("card");
  x.core.todos.save(todo, { state: "done" }, turn);
  expect(x.store.get("select state from todos where id=?", todo)!.state).toBe("done");
});

test("普通的话和按住倒数一起存：中间断电，重开后也不会抢着发", async () => {
  const { core } = await fixture();
  const id = await waiting(core);
  const hold = core.gate.ownerSpoke.bind(core.gate);
  core.gate.ownerSpoke = () => { expect(core.store.sqlite.inTransaction).toBe(true); hold(); };
  core.ownerSays("别发", "网页");
  expect(core.gate.row(id).held).toBe(1);
  // 存这句话时按不住，这句话也不能单独留下。
  const said = () => core.store.get("select count(*) n from inbox where who='owner'")!.n;
  const before = said();
  core.gate.ownerSpoke = () => { throw Error("断电"); };
  expect(() => core.ownerSays("别发了", "网页")).toThrow();
  expect(said()).toBe(before);
});
