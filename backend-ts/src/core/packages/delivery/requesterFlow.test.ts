import { expect, test } from "bun:test";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { fauxBrain } from "../../exam/faux.ts";
import type { Mail } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { type Board, issuesPackage } from "../issues/issues.ts";
import { openShop } from "./shopFixture.ts";

for (const path of ["直接验收", "又只读补验", "主人点名补验", "延后复查", "核对过期、出卡受阻后重试"]) test(`同事请发 DEV，主人批准后${path}：给原来的人拟回信，批准派单不等于批准发信`, async () => {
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
    const send = daily.actions.find(action => action.name === "send_message")!;
    send.replyTo = (mail, text) => mail.who === "other" ? { to: mail.name, text } : undefined;
    core.plug(daily);
    const tools = buildTools(core);
    const use = async (name: string, args: object) => {
      const result = await tools.find(one => one.name === name)!.execute("call", args as never, undefined, undefined, undefined as never);
      return (result.content[0] as { text: string }).text;
    };
    const text = "官网横幅已发到 DEV，等你确认回复孟浩。", reply_text = "已上 DEV，麻烦验收一下。";
    const draft = { issues: [1], text, reply: "draft", reply_text };
    const checked = async () => {
      await use("check_issue_reports", { issues: [1] });
      viewText(core, core.loop.current!);
    };
    const report = async () => {
      await checked();
      return use("tell_owner", draft);
    };
    const reports = () => core.store.all("select text from conversation where how='proactive' and channel='看板'");
    const cards = () => core.store.all("select state from grants where action='send_message'");
    const take = async (key: string) => {
      const mail = core.store.get<Mail>("select * from inbox where who='result' and key=?", key)!;
      const turn = await b.turn("result", mail.body, { name: mail.name, followsUp: !!mail.follows_up, todo: mail.todo ?? undefined });
      core.inbox.done(turn.mails.map(one => one.id));
      core.inbox.take([mail.id]);
      turn.channel = mail.channel;
      turn.mails = [mail];
      return turn;
    };

    await b.pass(0); // 先处理开机时的早间巡视，避免它和这次回信共用测试剧本。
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
    if (path === "核对过期、出卡受阻后重试") await checked();
    expect(await use("run_command", { level: "look", command: "curl -fsS " + server.url.href, what: "核对 DEV 版本" })).toContain(x.repo.head());
    expect(await use("record_delivery_check", { deliveryId: check.deliveryId, rev: check.rev, candidateId: check.candidateId,
      attemptId: check.attemptId, items: check.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "已核实 DEV 版本" })) })).not.toContain("没做");
    await x.until(() => expect(x.now()?.phase).toBe("delivered"));
    expect((pack.page!.view() as Board).issues).toMatchObject([{ id: 1, status: "done" }]);

    let key = "change-result:" + check.attemptId;
    if (path === "核对过期、出卡受阻后重试") {
      // 刚才核对时看板还在等验收，不能用旧结论出卡。重新核对后再模拟发送工具拒收。
      expect(await use("tell_owner", draft)).toContain("重新核对");
      expect(cards()).toEqual([]);
      expect(reports()).toEqual([]);
      send.refuse = () => "模拟会话不可用";
      expect(await report()).toContain("模拟会话不可用");
      expect(cards()).toEqual([]);
      expect(reports()).toEqual([]);
      delete send.refuse;
      expect(await report()).not.toContain("没做");
    } else if (path === "延后复查") {
      b.end();
      const useTool = (name: string, args: Parameters<typeof call>[1]) => say(call(name, args), { stopReason: "toolUse" });
      const fake = await fauxBrain([
        useTool("tell_owner", { issues: [1], reply: "just_fyi", when: "later", at: "2027-03-08 10:15" }), say(""),
        useTool("check_issue_reports", { issues: [1] }), useTool("tell_owner", draft), say(""),
      ]);
      const previous = core.options.brain;
      core.options.brain = fake.brain;
      await b.pass(120);
      expect(fake.left()).toBe(3);
      expect(cards()).toEqual([]);
      expect(reports()).toEqual([]);
      b.clock.set(Date.parse("2027-03-08T10:15"));
      await b.pass(0);
      expect(fake.left()).toBe(0);
      core.options.brain = previous;
    } else await take(key);
    if (path === "又只读补验" || path === "主人点名补验") {
      const named = path === "主人点名补验";
      if (named) await b.turn("owner", "接着 J1 补验手机横幅再回孟浩");
      await use("job_code_look", { project: "~/repo", task: "只读补验手机横幅", ...(named ? { continue: "J1" } : {}) });
      b.end();
      await x.until(() => expect(core.jobs.row(2)?.state).toBe("done"));
      expect(x.asks[1]).toMatchObject({ mode: "look", thread: "原来的对话" });
      key = "chat-look:" + check.attemptId + ":J2";
      await take(key);
    }
    if (path === "直接验收" || path === "又只读补验" || path === "主人点名补验") expect(await report()).not.toContain("没做");
    expect(core.gate.row(2)).toMatchObject({ action: "send_message", state: "card" });
    expect(JSON.parse(core.gate.row(2).args)).toEqual({ to: "孟浩", text: reply_text });
    // 验收信后又收到终局信，或者断线重放同一结果，不能产生第二条汇报或第二张卡。
    await take(key);
    await report();
    b.end();
    await b.pass(10);
    expect(reports()).toEqual([{ text }]);
    expect(cards()).toEqual([{ state: "card" }]);
    expect(b.world.effects()).toEqual([]);
    if (path === "直接验收") {
      // 业务接线要能从原件追到执行、批准和独立的沟通责任。验收成功没有代发。
      const links = core.store.all("select entity_type,entity_id from matter_links where role='owner'");
      for (const kind of ["inbox","todo","turn","job","attempt","delivery","session","issue","grant"])
        expect(links.some(row => row.entity_type === kind)).toBe(true);
      const send = core.store.get("select * from matter_sends where grant_id=2")!;
      const plan = JSON.parse(send.plan);
      expect(JSON.parse(core.gate.row(2).spec).matterRef).toBe(send.ref);
      expect(plan).toMatchObject({ job: 1, deliveryId: check.deliveryId, basis: { rev: 1, matterId: expect.any(String) } });
      expect(plan.basis.decidedSeq).toBe(plan.basis.lastSeq);
      expect(core.store.get("select progress from matter_obligations")?.progress).toBe("delivered");
      expect(core.store.get("select state from matter_outbox where purpose='draft'")?.state).toBe("awaiting");
      expect(core.store.get("select state from matters")?.state).toBe("open");
    }
    expect(core.gate.approve(2)).toBe(true);
    await b.pass(6);
    expect(b.world.effects()).toMatchObject([{ action: "send_message", args: { to: "孟浩", text: reply_text } }]);
    if (path === "直接验收") {
      core.tick();
      expect(core.store.get("select progress from matter_obligations")?.progress).toBe("notified");
      expect(core.store.get("select state from matters")?.state).toBe("closed");
      core.tick();
      expect(core.store.all("select * from source_events where kind='receipt'")).toHaveLength(1);
      expect(b.world.effects()).toHaveLength(1);
    }
  } finally { server.stop(true); await x.close(); }
}, 25_000);
