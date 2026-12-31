import { expect } from "bun:test";
import { join } from "node:path";
import { createAssistantMessageEventStream, fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { usageFrom } from "../usage.ts";
import { chatPackage } from "../packages/chat.ts";
import { fakeDws } from "../packages/chatFixture.ts";
import type { plugged } from "../packages/plugged.ts";
import { type Board, issuesPackage } from "../packages/issues/issues.ts";
import { type Shop, openShop, workshop } from "../packages/delivery/shopFixture.ts";
import { fauxBrain } from "./faux.ts";

type Link = ReturnType<typeof plugged>;
type Hooks = Parameters<Link["listen"]>[0];
const account = "fake-org:fake-user";
const clockAt = (time: string) => Date.parse("2027-03-08T" + time);
const use = (name: string, args: Parameters<typeof call>[1]) => say(call(name, args), { stopReason: "toolUse" });

/** 假插件只负责提供原件和回执。收件、账号复核、审批、原件与责任的关联都用实际聊天包。 */
function channel(shop: Shop) {
  const old = process.env.PATH;
  // 登录复核走子进程，仅向它提供测试用 dws 和系统工具。
  const world = fakeDws("/usr/bin:/bin");
  world.flag("watch-account");

  const history = new Map<string, SourceEventLine>();
  const sent: { chat: unknown; to: unknown; text: string }[] = [];
  let hooks!: Hooks, flush!: () => void;
  const link = {
    source: { catch_up: "history" },
    listen(h: Hooks) { hooks = h; h.up(account); return () => {}; },
    async person() { return { ok: true, self: { name: "我" } }; },
    async history({ key }: { key: string }, from: number, until: number) {
      return { complete: true, lines: [...history.values()].filter(row => {
        const at = Date.parse(row.occurred_at);
        return row.chat.key === key && at >= from && at < until;
      }) };
    },
    async send(_key: string, target: Record<string, unknown>, text: string, bound: string) {
      if (bound !== account) throw Error("发送账号不匹配");
      sent.push({ chat: target.conversationId, to: target.openDingtalkId, text });
      return { kind: "sent", providerMessageRef: "sent-" + sent.length };
    },
  } as unknown as Link;
  const pack = () => chatPackage({ plugin: "dingtalk", name: "钉钉", work: shop.dir, dir: join(shop.dir, "chat"),
    home: shop.dir, clock: shop.b.clock, settings: { on: true, set: {} }, quiet: [60_000, 60_000],
    catchUpAfter: 1, link, onFlush(f) { flush = f; } });
  const post = (id: string, key: string, text: string, owner = false) => {
    const row: SourceEventLine = history.get(id) ?? {
      type: "event", id, occurred_at: new Date(shop.b.clock.now()).toISOString(), is_self: owner,
      chat: { key, type: "direct", label: "孟浩" }, thread_key: key, text, url: null, truncated: false,
      sender: owner ? { key: "me", name: "我" } : { key: "P1", name: "孟浩" },
      reply_target: { chat: "direct", conversationId: key, openDingtalkId: "P1" }, hints: {},
    };
    history.set(id, row);
    if (!shop.b.core.dead) hooks.event(row, account);
  };
  return {
    pack, post, sent, flush: () => flush(),
    verify() { expect(Bun.which("dws", { PATH: process.env.PATH })).toBe(world.at("bin/dws")); },
    close() { process.env.PATH = old; world.remove(); },
  };
}

export async function finalChain(mode: "deploy" | "pause" | "repair") {
  const fake = await fauxBrain();
  const repair = mode === "repair", held = Promise.withResolvers<string>();
  const reviews: Shop["asks"] = [];
  const ci: string[] = [], reads: string[] = [], errors: string[] = [];
  const stages: [string, number][] = [];
  let stageAt = performance.now(), approvals = 0, calls = 0, a = "";
  function stage(name: string) {
    const now = performance.now();
    stages.push([name, Math.round((now - stageAt) * 10) / 10]);
    stageAt = now;
  }
  const shop = await openShop({
    readOnly: true,
    before(repo) {
      repo.git("switch", "-qc", "A");
      repo.write("banner.txt", "横幅 A\n");
      a = repo.commit("更新横幅", "banner.txt");
      repo.git("switch", "-qc", "app-dev", "main");
      repo.git("push", "-q", "origin", "app-dev");
    },
    ai({ repo, n, prompt, ran }) {
      stage("派到作者" + n);
      if (mode === "pause") return held.promise;
      if (repair) {
        repo.write("banner.txt", n === 1 ? "横幅 A，宽屏\n" : "横幅 A，宽屏和窄屏\n");
        ran("bun test banner.test.ts");
        return "提交：" + repo.commit("更新横幅 " + n, "banner.txt");
      }
      if (n !== 1 || !prompt.includes("主人同意了这一次上线")) throw Error("未获批准或重复执行");
      repo.git("merge", "--no-ff", "-qm", "合入 A", a);
      ran("bun test banner.test.ts");
      repo.git("push", "-q", "origin", "app-dev");
      const version = remote();
      if (bare.git("show", version + ":banner.txt") !== "横幅 A" || bare.git("rev-parse", version + "^2") !== a)
        throw Error("假 CI 的来源或横幅内容不匹配");
      ci.push(version);
      b.clock.set(clockAt("11:58:00"));
      stage("推送和假 CI");
      return "已部署 DEV\n提交：" + version;
    },
    review(job) {
      reviews.push(job);
      stage("独立评审" + reviews.length);
      const narrow = shop.repo.git("show", "HEAD:banner.txt").includes("窄屏");
      job.step({ thread: "review-P1", said: narrow ? "已覆盖窄屏，复验通过" : "横幅缺少窄屏适配" });
    },
  });
  const { b } = shop, bare = workshop(shop.bare);
  const remote = () => bare.git("rev-parse", "refs/heads/app-dev");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    const version = ci.at(-1);
    if (!version) return new Response("还没有发布", { status: 404 });
    reads.push(version);
    return Response.json({ environment: "dev", status: "succeeded", version });
  } });
  const task = repair ? "本地修好横幅，验收：宽屏和窄屏都能显示" : `把 A 的 ${a} 合入 app-dev 并部署 DEV，验收地址 ${server.url.origin}`;
  const approval = repair ? "孟浩请改横幅，确认后只做本地修复。" : "孟浩请发 DEV，请确认部署。";
  const result = repair ? "横幅已在本地修好并复验，未发布，等你确认回信。" : "横幅已核实发到 DEV，等你确认回信给孟浩。";
  const reply = repair ? "横幅已在本地修好，宽屏和窄屏都复验了。" : "A 已发到 DEV，麻烦验收。";
  const summaries: ReturnType<typeof createAssistantMessageEventStream>[] = [];
  const { runtime } = fake.brain, stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => {
    if (usageFrom.getStore()?.source !== "context") { calls++; return stream(model, context, options); }
    const slow = createAssistantMessageEventStream();
    summaries.push(slow);
    return slow;
  };
  let turnId = -1, step = 0;
  // 只给假模型排工具调用。信箱、回合调度、执行、评审、看板及审批都由 Core 驱动。
  const answer: FauxResponseStep = context => {
    const turn = b.core.loop.current!;
    if (turn.id !== turnId) { turnId = turn.id; step = 0; }
    const [mail] = turn.mails, key = mail.key ?? "";
    const last = context.messages.filter(m => m.role === "toolResult").at(-1);
    const lastText = last?.content.map(c => c.type === "text" ? c.text : "").join("") ?? "";
    const i = step++;
    if (i && (last?.isError || lastText.startsWith("没做："))) errors.push(last?.toolName + " " + lastText.slice(0, 200));
    if (key === "dingtalk:e1") {
      if (i === 0) return use("save_todo", { title: "官网横幅", want: task, next: "wait_for", next_step: "等横幅验收" });
      if (i === 1) return use("job_code", { project: "~/repo", task, todo: "T1", ...(repair ? {} : { then: "deploy" }) });
      if (i === 2) return use("tell_owner", { reply: "wants_action", text: approval });
    } else if (key.startsWith("change:") && mode === "pause") {
      // 作者已回信，但 CI 状态仍未核实。原单稍后再查，不能重派、免回或把暂停报成已成功。
      if (!i) return use("schedule_review", { issues: [1], at: "2027-03-08 12:10" });
    } else if (key.startsWith("change:")) {
      if (!repair && i === 0) return use("run_command", { level: "look", command: "curl -fsS " + server.url.href, what: "核实 DEV 版本" });
      if (i === (repair ? 0 : 1)) {
        const { deliveryId, rev, candidateId, attemptId, requirements } = JSON.parse(mail.body.split("验收依据：").at(-1)!);
        const pass = repair || lastText.includes(remote());
        // 补做后不再点名评审，必须由程序续原会话。
        const review: Record<string, string> = repair && shop.asks.length > 1 ? {} : { review: repair ? "deep" : "skip" };
        stage("验收" + shop.asks.length);
        return use("record_delivery_check", { deliveryId, rev, candidateId, attemptId, ...review,
          items: requirements.map(({ id }: { id: string }) => ({ requirementId: id, verdict: pass ? "pass" : "unknown",
            reason: repair ? "已交回本地提交，需独立复核横幅" : pass ? "已核对 DEV 实际版本" : "缺少实际版本" })) });
      }
    } else if (key.startsWith("change-review:") && !i) {
      return use("decide_code_review", mail.body.includes("缺少窄屏适配")
        ? { decision: "repair", reason: "请补上横幅窄屏适配" } : { decision: "accept", reason: "窄屏和宽屏都通过原评审复验" });
    } else if (key.startsWith("change-result:") && mode !== "pause") {
      if (!i) return use("check_issue_reports", { issues: [1] });
      if (i === 1) return use("tell_owner", { issues: [1], reply: "draft", text: result, reply_text: reply });
    } else if (key === "dingtalk:e3" && !i) {
      const shown = JSON.stringify(context.messages.at(-1));
      const matterId = /matter:v1:[0-9a-f]+/.exec(shown)?.[0];
      const sourceId = Number(/本轮可核对的原件：E(\d+)/.exec(shown)?.[1]);
      if (!matterId || !sourceId) errors.push("主脑缺少本人回信或事项的原件编号");
      return use("update_matter", { operation: "notify", sourceId, matterId: matterId ?? "", reason: "主人已明确回给孟浩本次 DEV 结果" });
    } else if (turn.from === "owner") {
      if (mail.body.includes("暂停 J1")) return !i ? use("guide_job", { job: "J1", purpose: "pause" }) : say(lastText);
      return say("已记下。");
    }
    return say("");
  };
  fake.add(...Array.from({ length: 80 }, () => answer));
  const issues = () => issuesPackage({ dir: join(shop.dir, "issues"), now: () => b.clock.now(), home: m => shop.nodes.homeOf(m), own: () => undefined });
  let pack = issues();
  const chat = channel(shop);
  async function close() {
    held.resolve("还没推，保留现场");
    server.stop(true);
    try { await shop.close(); }
    finally {
      for (const s of summaries) s.push({ type: "done", reason: "stop", message: say("迟到的整理") });
      chat.close();
    }
  }
  try {
    chat.verify();
    b.core.options.brain = fake.brain;
    b.core.plug(pack);
    b.core.plug(chat.pack());
    b.clock.set(clockAt("11:36:17"));
    await b.pass(0);
  } catch (error) { await close(); throw error; }
  const request = repair ? "麻烦本地修好横幅，宽屏和窄屏都要能显示" : "麻烦把 A 分支的 " + a + " 发到 DEV";
  stage("准备");
  return {
    shop, b, ci, a, reads, remote, errors, approval, result, reply, sent: chat.sent, reviews, summaries,
    calls: () => calls,
    board: () => (pack.page!.view() as Board).issues,
    cards: () => b.core.store.all("select action,state from grants order by id"),
    notices: () => b.core.store.all("select text from conversation where how='proactive' order by id").map(row => row.text),
    lastReply: () => b.core.store.get("select text from conversation where how='reply' order by id desc limit 1")?.text,
    async request() {
      chat.post("e1", "C1", request);
      chat.post("e1", "C1", request);
      chat.flush();
      await b.core.idle();
      expect(errors).toEqual([]);
      stage("收信与分派");
    },
    approve(id: number) {
      if (id === 1) b.clock.set(clockAt("11:39:00"));
      const approved = b.core.gate.approve(id, shop.phone.id);
      if (approved) approvals++;
      return approved;
    },
    async finish() {
      await shop.until(() => {
        if (!errors.length) expect(["delivered", "blocked", "failed"]).toContain(shop.now()?.phase ?? "");
      });
      expect(shop.now()?.phase, shop.now()?.reason).toBe(mode === "pause" ? "blocked" : "delivered");
      await b.core.idle();
      expect(errors).toEqual([]);
      stage("终局");
    },
    offlineReply() {
      b.core.close();
      b.clock.set(clockAt("13:51:00"));
      chat.post("e3", "C1", "A 已部署到 DEV，版本是 " + remote(), true);
      stage("停机期间本人回信");
    },
    async ownerReplies() {
      b.clock.set(clockAt("13:51:00"));
      chat.post("e3", "C2", "A 已部署到 DEV，版本是 " + remote(), true);
      chat.flush();
      await b.core.idle();
      await b.pass(1);
      expect(errors).toEqual([]);
      stage("主人亲自回信");
    },
    async reboot() {
      if (!b.core.dead) await b.core.idle();
      stage("重启前处理");
      pack = issues();
      b.swap({ brain: fake.brain, packages: [...shop.nodes.packages(), pack, chat.pack()] });
      await b.reboot(5);
      await shop.until(() => {
        const offsets = b.core.store.all("select gap from source_offsets where source='dingtalk' and account_key=?", account);
        expect(offsets.length).toBeGreaterThan(0);
        expect(offsets.every(r => !r.gap)).toBe(true);
      });
      await b.core.idle();
      stage("重启");
    },
    async hang() {
      await shop.until(() => expect(shop.asks).toHaveLength(1));
      for (let n = 0; n < 12 && !summaries.length; ++n) {
        b.core.ownerSays("第" + n + "份日志：" + "核对发布结果".repeat(1_300), "手机");
        await b.core.idle();
      }
      stage("摘要开始");
    },
    release() { held.resolve("还没推，保留现场"); stage("插话"); },
    report(name: string, timing = {}) {
      const db = b.core.store;
      const interventions = db.all("select id from inbox where who='owner' and body not like '%份日志：%'").length;
      const proactive = db.all("select id from conversation where how='proactive'").length;
      const personal = db.all("select id from source_events where origin='owner' and source='dingtalk'").length;
      console.info("R56 " + name, JSON.stringify({ ms: stages, ...timing, approvals, interventions, personal, proactive, calls, sent: chat.sent.length }));
    },
    close,
  };
}
export type Chain = Awaited<ReturnType<typeof finalChain>>;
