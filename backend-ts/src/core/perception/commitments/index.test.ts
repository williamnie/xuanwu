import { afterEach, expect, test } from "bun:test";
import { DAY, MINUTE } from "../../clock.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import { MATTER_VERSION, type ChatFact } from "../../matters/contracts.ts";
import { matterKey, recordFacts } from "../../matters/store.ts";
import type { Mail } from "../../inbox.ts";
import type { Turn } from "../../turn.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function setup() {
  b = await bench();
  const { createCommitmentStore, scanCommitments, commitmentContext, nextCommitmentAt } = await import("./index.ts");
  let visible = true;
  const messages = new Map<string, string>();
  const plug = () => {
    createCommitmentStore(b.core.store);
    b.core.plug({ id: "chat-test", actions: [], matterText(source, account, native) {
      if (visible && source === "chat-test" && account === "me") return messages.get(native);
    } });
  };
  plug();
  const write = (nativeId: string, text: string, origin: ChatFact["origin"] = "owner", over: Partial<ChatFact> = {}) => {
    const fact: ChatFact = { v: MATTER_VERSION, nativeId, revision: "1", origin, kind: "chat", source: "chat-test", accountKey: "me",
      chatKey: "chat-1", actorKey: origin === "owner" ? "me" : "mate", recipientKey: origin === "owner" ? "mate" : "me",
      direction: origin === "owner" ? "outgoing" : "incoming", occurredAt: b.clock.now() - 3 * DAY, receivedAt: b.clock.now(),
      ref: "ref:" + nativeId, text, ...over };
    messages.set(nativeId, text);
    return { fact, id: recordFacts(b.core.store, [fact])[0] };
  };
  const scan = (minutes = 0) => {
    b.clock.set(b.clock.now() + minutes * MINUTE);
    scanCommitments(b.core);
    return b.core.store.all<Mail>("select * from inbox where channel='承诺复查' order by id");
  };
  const context = (mail: Mail) => commitmentContext(b.core, { from: "self", mails: [mail] } as Turn);
  return { scan, write, context, plug, due: () => nextCommitmentAt(b.core), visible: (yes: boolean) => { visible = yes; } };
}

test("R02/16 没有旧来信的主人承诺与闲聊只交主脑判断，原件可见时回读，重复巡视不主动通知", async () => {
  const { write, scan, context, due, plug } = await setup();
  const a = write("first", "明早把样片给你");
  write("ack", "我看看");
  write("other", "明天我会发给你", "other");
  write("sent", "已经代发", "delegated");
  write("revoked", "已撤销资料", "owner", { unavailable: "revoked" });
  expect(due()).toBeGreaterThan(b.clock.now());
  const [mail] = scan(20);
  expect(mail.who).toBe("self");
  expect(mail.follows_up).toBe(0);
  expect(JSON.stringify(mail)).not.toContain("样片");
  const text = context(mail);
  for (const part of ["明早把样片给你", "我看看", "明天我会发给你", "update_matter", "sourceId", "不代表授权", "跨会话"]) expect(text).toContain(part);
  expect(text).not.toMatch(/已经代发|已撤销资料/);
  expect(b.core.store.all("select * from source_inbox where source_id=? and inbox_id=?", a.id, mail.id)).toHaveLength(1);
  expect(b.core.store.all("select * from matters")).toHaveLength(0);
  expect(b.core.store.all("select * from todos")).toHaveLength(0);
  expect(b.core.store.all("select * from conversation where how='reminder'")).toHaveLength(0);
  await b.reboot(3600);
  plug();
  expect(scan()).toHaveLength(1);
});

test("R17/19 原信尚未处理时不复查，缺判定退避，读权收回后不泄漏，重连后去重", async () => {
  const { write, scan, context, visible } = await setup();
  const { fact, id } = write("query", "请调查附件", "other");
  const inbox = b.core.inbox.put({ who: "other", name: "甲", channel: "原群", body: "已收到" })!;
  recordFacts(b.core.store, [fact], { inboxIds: [inbox] });
  expect(scan(20)).toHaveLength(0);
  b.core.inbox.done([inbox]);
  const [mail] = scan(20);
  visible(false);
  expect(context(mail)).toContain("无法核实");
  expect(context(mail)).not.toContain("请调查附件");
  b.core.inbox.done([mail.id]);
  expect(scan()).toHaveLength(1);
  expect(scan(60)).toHaveLength(1);
  visible(true);
  const mails = scan(180);
  expect(mails).toHaveLength(2);
  b.core.store.run("update source_events set analysis='ignored' where id=?", id);
  b.core.inbox.done([mails[1].id]);
  expect(scan(1440)).toHaveLength(2);
  expect(b.core.gate.open()).toHaveLength(0);
});

test("R04/16 改期后旧提醒失效，到期只叫醒主脑；已兑现、主人暂停后不会再次催", async () => {
  const { write, scan, context, due } = await setup();
  const { id, fact } = write("promise", "给你整理调研结果");
  const { store } = b.core;
  recordFacts(store, [fact], { matter: { id: "m", goal: "调研" } });
  const mid = matterKey("m"), after = (n: number) => b.clock.now() + n * MINUTE;
  store.run("insert into matter_obligations(matter_id,id,request_id,beneficiary_key,deliverable_key,deliverable,responsible_key,progress,due_at,due_words) values(?,?,?,?,?,?,?,?,?,?)",
    mid, "r", id, "{}", "report", "给调研结果", "me", "responded", after(30), "半小时后");
  expect(due()).toBe(after(30));
  store.run("update matter_obligations set due_at=?, due_words='改成两小时后'", after(120));
  expect(scan(30)).toHaveLength(0);
  const [mail] = scan(90);
  expect(context(mail)).toContain("改成两小时后");
  expect(context(mail)).toContain("matter:v1:");
  store.run("update matters set state='paused'");
  expect(context(mail)).not.toContain("给你整理调研结果");
  b.core.inbox.done([mail.id]);
  expect(scan(1440)).toHaveLength(1);
  store.run("update matter_obligations set progress='notified'");
  store.run("update matters set state='open'");
  expect(scan(1440)).toHaveLength(1);
  expect(store.all("select * from alarms")).toHaveLength(0);
});

test("R19 缺页、账号切换和同号旧修订不能推断没人回复或读到别人的正文", async () => {
  const { write, scan, context } = await setup();
  const { fact } = write("new", "我帮你查一下");
  recordFacts(b.core.store, [fact], { offset: { previous: null, next: {
    source: fact.source, accountKey: fact.accountKey, objectKey: fact.chatKey, cursor: "p1", gap: "缺页", coveredThrough: null,
  } } });
  write("else", "另一个账号", "owner", { accountKey: "somebody" });
  write("gone", "以前的秘密");
  write("gone", "后来删除", "owner", { revision: "2", unavailable: "deleted" });
  const [mail] = scan(20);
  expect(context(mail)).toMatch(/缺页.*不能/);
  expect(context(mail)).not.toMatch(/另一个账号|以前的秘密|后来删除/);
  expect(scan(300)).toHaveLength(1);
});

test("R16 首次主动承诺尚无明确收件人时，仍按约复查，新改期能回到原事项", async () => {
  const { write, scan, context, due } = await setup();
  const { fact } = write("first", "明早给你", "owner", { recipientKey: null });
  const { store } = b.core;
  recordFacts(store, [fact], { matter: { id: "first", goal: "首份样片" } });
  const at = b.clock.now() + 60 * MINUTE;
  store.run("update matters set next_at=?", at);
  expect(due()).toBe(at);
  write("later", "改成明晚给你", "owner", { recipientKey: null });
  const [mail] = scan(15);
  expect(context(mail)).toContain("首份样片");
  expect(context(mail)).toContain("matter:v1:");
  expect(context(mail)).toContain(b.core.todos.zone);
  store.run("update source_events set analysis='ignored' where native_id='later'");
  b.core.inbox.done([mail.id]);
  const [, check] = scan(45);
  expect(context(check)).toContain("明早给你");
  expect(store.all("select * from matter_obligations")).toHaveLength(0);
});

test("R16 真实 tick 送达主脑当前上下文，工具按同一约定改期，过时复查不再带原文", async () => {
  const { buildTools } = await import("../../tools.ts");
  const { viewText } = await import("../../view.ts");
  const { dayAt, clockAt } = await import("../../followup/time.ts");
  const { write, context } = await setup();
  const { core } = b, db = core.store;
  const at = (minutes: number) => {
    const ms = b.clock.now() + minutes * MINUTE;
    return dayAt(ms, core.todos.zone) + " " + clockAt(ms, core.todos.zone);
  };
  const check = async (sourceId: number) => {
    b.clock.set(b.clock.now() + 12 * MINUTE);
    core.tick();
    const mail = db.get<Mail>(`select i.* from inbox i join source_inbox l on l.inbox_id=i.id
      where i.channel='承诺复查' and l.source_id=? order by i.id desc limit 1`, sourceId)!;
    expect(mail).toBeDefined();
    const turn = await b.turn("self", "巡视");
    turn.mails = [mail];
    core.inbox.take([mail.id]);
    return turn;
  };
  const tool = buildTools(core).find(t => t.name === "update_matter")!;
  const call = async (args: object) => tool.execute("check", args as never, undefined, undefined, undefined as never);
  const original = write("original", "我一小时后把图给你");
  const first = await check(original.id);
  expect(viewText(core, first)).toContain("我一小时后把图给你");
  await call({ sourceId: original.id, operation: "track", goal: "发送确认图", reason: "本人约定", checkAt: at(60) });
  b.end();
  const saved = db.get("select * from matter_refs")!;
  const later = write("changed", "我改成两小时后给你");
  const next = await check(later.id);
  expect(viewText(core, next)).toContain(saved.canonical_id);
  await call({ sourceId: later.id, operation: "reschedule", matterId: saved.canonical_id, reason: "主人改期", checkAt: at(120) });
  expect(context(next.mails[0])).not.toContain("我改成两小时后给你");
  expect(db.all("select * from matters")).toHaveLength(1);
  expect(db.get("select next_at from matters")?.next_at).toBe(b.clock.now() + 120 * MINUTE);
  expect(db.all("select * from grants")).toHaveLength(0);
  expect(db.all("select * from todos")).toHaveLength(0);
  expect(db.all("select * from alarms")).toHaveLength(0);
  expect(db.all("select * from conversation where how in ('reminder','proactive')")).toHaveLength(0);
});

test("S4 群聊两百句闲聊不会淹没真正的委托，已读原信不重复叫醒，未接手的请求仍查漏", async () => {
  const { write, scan, context } = await setup();
  for (let i = 0; i < 200; i++) write("casual-" + i, i % 2 ? "哈哈哈" : "中午吃什么", "other");
  const finish = (id: string, text: string) => {
    const { fact } = write(id, text, "other");
    const mail = b.core.inbox.put({ who: "other", name: "甲", channel: "项目群", body: text })!;
    recordFacts(b.core.store, [fact], { inboxIds: [mail] });
    b.core.inbox.read([mail]); b.core.inbox.done([mail]);
  };
  finish("hello", "早上好");
  finish("request", "把准备好的资料归档，另外请给我确认目录");
  write("mixed", "哈哈哈，帮忙复查 staging 的发版配置", "other");
  const [mail] = scan(20);
  expect(context(mail)).toContain("归档");
  expect(context(mail)).toContain("发版配置");
  expect(context(mail)).not.toMatch(/中午吃什么|早上好|"哈哈哈"/);
  expect(context(mail)).not.toContain("历史可能缺页");
  b.core.inbox.read([mail.id]); b.core.inbox.done([mail.id]);
  expect(scan(60)).toHaveLength(1);
});

test("R19 一人跨群给同一委托人回话，复查给出可核实候选，不混另一个账号或同名人", async () => {
  const { write, scan, context } = await setup();
  const { fact } = write("orig", "发样片", "other");
  recordFacts(b.core.store, [fact], { matter: { id: "clip", goal: "项目样片" } });
  write("reply", "样片发你了", "owner", { chatKey: "other-chat" });
  const [mail] = scan(20);
  expect(context(mail)).toContain("项目样片");
  expect(context(mail)).toContain("matter:v1:");
});

test("S4 未点名群的客套和普通应和不再反复进主脑，引用主人和当事人的同文答复仍进复查", async () => {
  const { write, scan, context } = await setup();
  const pack = b.core.packages.find(p => p.id === "chat-test")!;
  pack.matterAudience = (_source, _account, native) => native === "quoted" ? "addressed" : "group";
  for (let i = 0; i < 160; i++) write("ok-" + i, i % 2 ? "好的" : "收到", "other");
  const quote = write("quoted", "收到", "other");
  const real = write("actual", "文档地址给我一份", "other");
  const [mail] = scan(20);
  expect(b.core.store.all("select source_id from source_inbox where inbox_id=? order by source_id", mail.id))
    .toEqual([{ source_id: quote.id }, { source_id: real.id }]);
  expect(context(mail)).toContain("文档地址");
});

test("S4 已有复查依据的普通来信不再生成同一复查，自主改期的承诺保留", async () => {
  const { write, scan, context } = await setup();
  const { fact } = write("done", "谢谢啦！", "other");
  const mail = b.core.inbox.put({ who: "other", name: "甲", channel: "项目群", body: fact.text })!;
  recordFacts(b.core.store, [fact], { inboxIds: [mail] });
  b.core.inbox.read([mail]); b.core.inbox.done([mail]);
  write("reschedule", "改到后天下午我给你");
  const [check] = scan(20);
  expect(context(check)).not.toContain("谢谢啦");
  expect(context(check)).toContain("改到后天");
});

test("R20 后台查漏碰到同链接反馈，只有待核编号，不带出另一个人的原话或已撤回资料", async () => {
  const { write, scan, context } = await setup();
  const url = "https://invite.example.test/Very-Specific";
  const a = write("prior", "机密：换成 " + url, "owner");
  recordFacts(b.core.store, [a.fact], { matter: { id: "prior", goal: "不可泄漏的项目名" } });
  write("feedback", "这个邀请进不去 " + url, "other", { actorKey: "second", chatKey: "other" });
  const [mail] = scan(20);
  expect(context(mail)).toContain("同一链接");
  expect(context(mail)).toContain("E" + a.id);
  expect(context(mail)).not.toMatch(/机密|不可泄漏/);
  recordFacts(b.core.store, [{ ...a.fact, revision: "2", unavailable: "deleted", text: "" }]);
  expect(context(mail)).not.toContain("同一链接");
  expect(b.core.store.all("select id from grants")).toHaveLength(0);
});

test("复查原件较长时，每项仍有能读完整的原件号和消息片段，其他插件状态不挤占本批",async()=>{
  const {write,scan}=await setup();
  const {fitView}=await import("../../context/brain.ts");
  const {viewText}=await import("../../view.ts");
  b.core.plug({id:"irrelevant",actions:[],now:()=>({label:"其它工作的资料",rows:Array(8).fill("工作细节".repeat(1200))})});
  const ids=Array.from({length:8},(_,i)=>write("msg"+i,"第"+i+"件核对"+"罕见内容拯救筛查".repeat(90)).id);
  const m=scan(11)[0];
  const text=fitView(viewText(b.core,{id:1,from:"self",channel:m.channel,name:m.name,mails:[m],followsUp:false,did:[],tools:0,startedAt:b.clock.now()}));
  const lines=text.split("\n").filter(s=>s.startsWith('{"sourceId":'));
  expect(lines.length).toBe(ids.length);
  const data=lines.map(line=>JSON.parse(line));
  for(const [i,id]of ids.entries())expect(data.find(r=>r.sourceId===id)?.text).toStartWith("第"+i+"件核对");
});
