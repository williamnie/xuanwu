import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Mail } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { type Board, issuesPackage } from "../issues/issues.ts";
import { openShop } from "./shopFixture.ts";

for (const extraCheck of [false, true]) test(`同事请发 DEV，主人批准后${extraCheck ? "又只读补验" : "直接验收"}：给原来的人拟回信，批准派单不等于批准发信`, async () => {
  const x = await openShop({ readOnly: true, ai({ repo, n, ran }) {
    ran();
    if (n > 1) return "手机显示正常\n没提交：只补验";
    repo.edit();
    const sha = repo.commit("修复横幅", "export.txt");
    repo.git("push", "-q", "origin", "HEAD:main");
    return "已部署 DEV\n提交：" + sha;
  } });
  const { b } = x, { core } = b;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => Response.json({ environment: "dev", version: x.remote() }) });
  try {
    const pack = issuesPackage({ dir: join(x.dir, "issues"), now: () => b.clock.now(), home: name => x.nodes.homeOf(name), own: () => undefined });
    core.plug(pack);
    const [daily] = b.world.packages(["daily"]);
    daily.actions.find(action => action.name === "send_message")!.replyTo = (mail, text) =>
      mail.who === "other" ? { to: mail.name, text } : undefined;
    core.plug(daily);
    const tools = buildTools(core);
    const use = async (name: string, args: object) => {
      const result = await tools.find(one => one.name === name)!.execute("call", args as never, undefined, undefined, undefined as never);
      return (result.content[0] as { text: string }).text;
    };
    const take = async (key: string) => {
      const mail = core.store.get<Mail>("select * from inbox where who='result' and key=?", key)!;
      const turn = await b.turn("result", mail.body, { name: mail.name, followsUp: !!mail.follows_up, todo: mail.todo ?? undefined });
      core.inbox.done(turn.mails.map(one => one.id));
      core.inbox.take([mail.id]);
      turn.channel = mail.channel;
      turn.mails = [mail];
      return turn;
    };

    await b.turn("other", "海哥，麻烦把 banner-update 上 DEV", { name: "孟浩" });
    const task = "更新横幅，部署 DEV，验收地址 " + server.url.origin;
    await use("save_todo", { title: "官网横幅", want: task, next: "wait_for", next_step: "等上线核验" });
    await use("job_code", { project: "~/repo", task, then: "deploy", todo: "T1" });
    await use("tell_owner", { reply: "wants_action", text: "孟浩请发 DEV，请确认部署。" });
    b.end();
    expect(b.state(1)).toBe("card");
    expect(core.gate.approve(1, x.phone.id)).toBe(true);
    await b.pass(6);
    const check = await x.done();
    await take("change:" + check.attemptId);
    expect(await use("run_command", { level: "look", command: "curl -fsS " + server.url.href, what: "核对 DEV 版本" })).toContain(x.repo.head());
    expect(await use("record_delivery_check", { deliveryId: check.deliveryId, rev: check.rev, candidateId: check.candidateId,
      attemptId: check.attemptId, items: check.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "已核实 DEV 版本" })) })).not.toContain("没做");
    await x.until(() => expect(x.now()?.phase).toBe("delivered"));
    expect((pack.page!.view() as Board).issues).toMatchObject([{ id: 1, status: "done" }]);

    let key = "change-result:" + check.attemptId;
    await take(key);
    if (extraCheck) {
      await use("job_code_look", { project: "~/repo", task: "只读补验手机横幅" });
      b.end();
      await x.until(() => expect(core.jobs.row(2)?.state).toBe("done"));
      expect(x.asks[1]).toMatchObject({ mode: "look", thread: "原来的对话" });
      key = "chat-look:" + check.attemptId + ":J2";
      await take(key);
    }
    const text = "官网横幅已发到 DEV，等你确认回复孟浩。", reply_text = "已上 DEV，麻烦验收一下。";
    const report = async () => {
      await use("check_issue_reports", { issues: [1] });
      viewText(core, core.loop.current!);
      return use("tell_owner", { issues: [1], text, reply: "draft", reply_text });
    };
    expect(await report()).not.toContain("没做");
    expect(core.gate.row(2)).toMatchObject({ action: "send_message", state: "card" });
    expect(JSON.parse(core.gate.row(2).args)).toEqual({ to: "孟浩", text: reply_text });
    // 断线重放同一结果，不能产生第二条汇报或第二张卡。
    await take(key);
    await report();
    b.end();
    await b.pass(10);
    expect(core.store.all("select text from conversation where how='proactive' and channel='看板'")).toEqual([{ text }]);
    expect(core.store.all("select state from grants where action='send_message'")).toEqual([{ state: "card" }]);
    expect(b.world.effects()).toEqual([]);
    expect(core.gate.approve(2)).toBe(true);
    await b.pass(6);
    expect(b.world.effects()).toMatchObject([{ action: "send_message", args: { to: "孟浩", text: reply_text } }]);
  } finally { server.stop(true); await x.close(); }
}, 25_000);
