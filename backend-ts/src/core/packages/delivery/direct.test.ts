import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { buildTools } from "../../tools.ts";
import { type Board, issuesPackage } from "../issues/issues.ts";
import { openShop, type Round, type Shop, type ShopOptions } from "./shopFixture.ts";

setDefaultTimeout(25_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });
const open = async (o: ShopOptions) => shop = await openShop(o);
const push = ({ repo, prompt, ran }: Round) => {
  repo.edit();
  const id = repo.commit("更新首页", "export.txt");
  ran("npm run check");
  if (prompt.includes("主人同意了这一次推送") || prompt.includes("主人同意了这一次上线")) repo.git("push", "-q", "origin", "HEAD:main");
  return `已推送，DEV 已上线\n提交：${id}`;
};

for (const [branch, goal] of [["Language-schema", "补上德语收录和站点地图"], ["newblog", "验证四篇博客和 NSFL 排序"]]) {
  test(`官网 ${branch} 一次交给代码 AI，先给需求，允许自行排障复测`, async () => {
    const x = await open({ ai: push, far: branch === "newblog" });
    const task = `把 ${branch} 合入 app-dev，${goal}，测试通过后只部署到 DEV。`;
    await x.ask(task, { then: "deploy" });
    await x.done();
    expect(x.asks).toHaveLength(1);
    const { prompt, whole } = x.asks[0];
    expect(prompt).toStartWith(task);
    expect(prompt).toBe(whole);
    expect(prompt.length - task.length).toBeLessThan(155);
    expect(prompt).not.toContain("就停下别上");
    for (const word of ["排障", "复测", "测试通过", "不重复", "部署", "提交：", "没提交："]) expect(prompt.slice(task.length)).toContain(word);
    expect(prompt).toContain("部署作业");
    expect(x.letter()).toContain("单独执行");
    expect(x.letter()).toContain("不拼接");
  });
}

for (const far of [false, true]) test((far ? "执行机" : "本机") + "：没填任何上线资料，一次授权后原助手直接推送，玄武查真实远端再结单", async () => {
  const x = await open({ ai: push, far });
  await x.ask("更新首页；推上去", { then: "push" });
  const seen = await x.done();
  expect(x.asks).toHaveLength(1);
  expect(x.asks[0].prompt).toContain("主人同意了这一次推送");
  expect(x.asks[0].prompt).toContain("推上去会自动上线");
  expect(x.remote()).not.toBe(x.first);
  expect(seen.candidate?.head).toBe(x.remote());
  const over = await x.accept();
  expect(over.phase).toBe("delivered");
  expect(over.reason).toContain("远端");
  expect(x.changes().effectSource(over.deliveryId)).toBeUndefined();
  expect(x.orders).toHaveLength(0);
});

test("同事请发 DEV，不批准不开工，批准只派一次，回报和远端都不能代替上线核实", async () => {
  const x = await open({ ai: push, trigger: "unknown" });
  const turn = await x.b.turn("other", "请上 DEV");
  x.b.core.gate.request("job_code", { project: "~/repo", then: "deploy", task: "合入 home-update-1，发布 DEV，禁止正式环境" }, turn);
  x.b.end();
  await x.b.pass(10);
  expect(x.b.state(1)).toBe("card");
  expect(x.asks).toHaveLength(0);
  x.b.core.gate.approve(1, x.phone.id);
  await x.b.pass(6);
  const seen = await x.done();
  expect(x.asks[0].prompt).toContain("主人同意了这一次上线");
  expect(x.asks[0].prompt).toContain("禁止正式环境");
  expect(x.asks[0].prompt).not.toContain("玄武验完另外安排");
  expect(seen.candidate?.head).toBe(x.remote());
  const result = await x.accept("pass", "代码助手说已经上线");
  expect(result.phase).toBe("blocked");
  expect(result.reason).toContain("核实");
  expect(x.asks).toHaveLength(1);
  expect(x.orders).toHaveLength(0);
});

for (const proofOf of ["实际版本", "错环境", "仅构建", "仅分支", "错站点", "错版本"]) test(`独立核实 DEV：${proofOf}，不能把其他证据算作已上线`, async () => {
  const x = await open({ ai: push });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => {
    const version = x.repo.head();
    return Response.json(proofOf === "仅构建" ? { name: "build", status: "success", commit: { id: version } }
      : proofOf === "仅分支" ? { commit: { id: version } }
      : { environment: proofOf === "错环境" ? "prod" : "dev", version: proofOf === "错版本" ? x.first : version });
  } });
  try {
    const target = proofOf === "错站点" ? "https://other.invalid" : server.url.origin;
    await x.ask("更新首页，上 DEV，验收地址 " + target, { then: "deploy" });
    const view = await x.done();
    const order = x.b.core.store.get("select * from inbox where key=?", "change:" + view.attemptId)!;
    const turn = await x.b.turn("result", "看执行结果");
    turn.mails = [order as never];
    const tools = buildTools(x.b.core);
    const use = async (name: string, args: object) => (await tools.find(one => one.name === name)!.execute("x", args as never, undefined, undefined, undefined as never)).content[0] as { text: string };
    const proof = await use("run_command", { level: "look", command: "curl -fsS " + server.url.href, what: "核实 DEV 实际版本" });
    expect(proof.text).toContain(proofOf === "错版本" ? x.first : x.repo.head());
    const result = await use("record_delivery_check", { deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId, attemptId: view.attemptId,
      items: view.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "已核对 DEV 在线版本 " + x.repo.head() })) });
    expect(result.text).not.toContain("没做：");
    await x.until(() => expect(["blocked", "delivered"]).toContain(x.now()?.phase ?? ""));
    expect(x.now()?.phase).toBe(proofOf === "实际版本" ? "delivered" : "blocked");
    expect(x.orders).toHaveLength(0);
    expect(x.asks).toHaveLength(1);
  } finally { server.stop(true); }
});

test("没有真的推上去时不能凭自报通过；验收失败不把发布权限交给自动补做", async () => {
  const x = await open({ ai: ({ repo, n }) => {
    if (n > 1) return "没有发布成功\n没提交：这次只发已有版本";
    repo.edit();
    return "已推\n提交：" + repo.commit("改首页", "export.txt");
  } });
  await x.ask("修改首页，改完推送", { then: "push" });
  expect((await x.accept()).phase).toBe("blocked");
  expect(x.now()?.reason).toContain("远端");
  expect(x.remote()).toBe(x.first);
  expect(x.asks).toHaveLength(1);
  await x.ask("只发布当前版到 DEV", { then: "deploy", shipOnly: true });
  await x.done();
  x.judge("fail", "DEV 页面不对");
  await x.until(() => expect(x.now()?.phase).toBe("blocked"));
  expect(x.asks).toHaveLength(2);
});

test("只上已有版本不让改代码；要求先问的只做本地，待明确同意后才可发", async () => {
  const x = await open({ ai: () => "只做了检查\n没提交：没有改动" });
  await x.ask("把当前版本发到 DEV", { then: "deploy", shipOnly: true });
  await x.done();
  expect(x.asks[0].prompt).toContain("主人同意了这一次上线");
  expect(x.asks[0].prompt).toContain("不要提交");
  await x.accept("unknown", "还没看到 DEV 版本");
  await x.ask("修好首页，问我再上线", { then: "deploy" });
  await x.done();
  expect(x.asks[1].prompt).not.toContain("主人同意了这一次上线");
  expect(x.asks[1].prompt).toContain("不推送");
  const over = await x.accept();
  expect(over.phase).toBe("blocked");
  expect(over.reason).toContain("确认");
});

test("看板排队的发布任务也由原代码助手直接做，拒绝非法 then", async () => {
  const x = await open({ ai: push });
  const board = issuesPackage({ dir: join(x.dir, "issues"), now: () => x.b.clock.now(), home: () => x.dir, own: () => undefined });
  x.b.core.plug(board);
  const turn = await x.b.turn("owner", "改一下");
  expect(() => x.b.core.gate.request("job_code", { project: "~/repo", task: "修复", then: "typo" }, turn)).toThrow();
  x.b.end();
  await board.outside!({ act: "create", by: "测试", issues: [{ title: "更新首页", project: "~/repo", body: "验收：远端内容正确", then: "push" }] }, "本机");
  await board.page!.press({ act: "move", issues: [1], to: "queued" });
  await x.b.pass(6);
  expect((await x.accept()).phase).toBe("delivered");
  await x.until(() => expect((board.page!.view() as Board).issues[0].status).toBe("done"));
  expect(x.asks).toHaveLength(1);
  expect(x.remote()).toBe(x.repo.head());
});

test("只读不能被只发布参数放宽，要求先确认也不准动已有版本", async () => {
  const x = await open({ ai: () => "没提交：没改代码" });
  const read = await x.b.turn("owner", "只看不改，看看 DEV 部署了没有");
  x.b.core.gate.request("job_code", { task: "上线", then: "deploy", shipOnly: true, project: "~/repo" }, read);
  x.b.end();
  await x.b.pass(6);
  await x.until(() => expect(["checking", "blocked"]).toContain(x.now()?.phase ?? ""));
  expect(x.asks).toHaveLength(0);
  await x.ask("只发已有版本，先问我再上线到 DEV", { shipOnly: true, then: "deploy" });
  await x.done();
  expect(x.asks[0].prompt).toContain("不要提交");
  expect(x.asks[0].prompt).not.toContain("主人同意了这一次上线");
});

test("只推送时，不能拿当前 main 已经同步证明目标 app-dev 已推", async () => {
  const x = await open({ ai: () => "没提交：未改代码" });
  await x.ask("将现有版本推送到 origin/app-dev", { then: "push", shipOnly: true });
  expect((await x.accept()).phase).toBe("blocked");
  expect(x.orders).toHaveLength(0);
});

test("只准本地改动时，助手擅自推到远端要拦下并报告", async () => {
  const x = await open({ ai: ({ repo }) => {
    repo.edit();
    const sha = repo.commit("改动", "export.txt");
    repo.git("push", "-q", "origin", "HEAD:main");
    return "提交：" + sha;
  } });
  await x.ask("改首页，不推送");
  expect(await x.stopped()).toContain("远端");
});

test("升级前的长期授权不能变成自动外发许可", async () => {
  const x = await open({ ai: push });
  const { core } = x.b;
  core.gate.draftGrant({ who: ["张三"], action: "job_code", args: { task: "*", project: "~/repo", then: "deploy" }, times: 3,
    period: "day", until: "2027-06-30", why: "张三的测试站发布" }, await x.b.turn("owner", "张三发测试环境时可以直接做"));
  core.store.run("update grants set cause=json_remove(cause,'$.dispatch') where id=1");
  expect(core.gate.approve(1)).toBe(true);
  core.gate.request("job_code", { project: "~/repo", task: "更新首页发 DEV", then: "deploy" }, await x.b.turn("other", "更新首页发 DEV"));
  expect(x.b.state(2)).toBe("card");
  expect(x.asks).toHaveLength(0);
});

/** 代码助手说上好了以后，玄武自己读一次线上版本再验收。 */
async function live(x: Shop, env: string) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ environment: env, version: x.repo.head() }) });
  return { url: server.url.href, close: () => server.stop(true), async check() {
    const view = await x.done(), turn = await x.b.turn("result", "看执行结果");
    turn.mails = [x.b.core.store.get("select * from inbox where key=?", "change:" + view.attemptId) as never];
    const tools = buildTools(x.b.core), use = (name: string, args: object) => tools.find(one => one.name === name)!.execute("x", args as never, undefined, undefined, undefined as never);
    await use("run_command", { level: "look", command: "curl -fsS " + server.url.href, what: "核实线上版本" });
    await use("record_delivery_check", { deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId, attemptId: view.attemptId,
      items: view.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "已核对在线版本" })) });
    await x.until(() => expect(["blocked", "delivered"]).toContain(x.now()?.phase ?? ""));
    return x.now()!.phase;
  } };
}

for (const words of ["更新首页，部署到 dev，不要部署到生产", "更新首页，先上 dev，别上线到正式环境"]) for (const env of ["dev", "prod"]) {
  test(`${words}：照样派上线，查到 ${env} 才${env === "dev" ? "" : "不"}算交付`, async () => {
    const x = await open({ ai: push }), site = await live(x, env);
    try {
      // 模型把任务写短了，主人的环境限制也要送到执行者手里。
      await x.ask(words + "，验收地址 " + site.url, { then: "deploy", task: "更新首页并上线，验收地址 " + site.url });
      expect(await site.check()).toBe(env === "dev" ? "delivered" : "blocked");
      const { prompt } = x.asks[0];
      expect(prompt).toContain("主人同意了这一次上线");
      expect(prompt).toContain(words.split("，").at(-1)!);
      expect(x.asks).toHaveLength(1);
    } finally { site.close(); }
  });
}

test("表单里的“不提交”不拦提交和推送", async () => {
  const x = await open({ ai: push });
  await x.ask("按钮改成点两下不提交", { then: "push" });
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.asks[0].prompt).not.toContain("这次不要提交");
  expect(x.remote()).toBe(x.repo.head());
});
