import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { bench, type Bench } from "../../exam/bench.ts";
import { fauxBrain } from "../../exam/faux.ts";
import type { Mail } from "../../inbox.ts";
import type { ChatFact } from "../../matters/contracts.ts";
import { recordFacts } from "../../matters/store.ts";
import { buildTools } from "../../tools.ts";
import type { Package } from "../../package.ts";
import type { Sorter } from "../../sort.ts";

let b: Bench;
afterEach(() => b?.dispose());

function channel() {
  const words = new Map<string,string>(), at = { audience:"direct" as "direct"|"addressed"|"group" };
  const plug: Package = { id:"test-chat", actions:[],
    matterText: (_s,account,key) => account === "me" ? words.get(key) : undefined,
    matterAudience: () => at.audience };
  const fact = (nativeId: string, text: string, more: Partial<ChatFact> = {}): ChatFact => {
    words.set(nativeId,text);
    return { v:1, source:plug.id, nativeId, revision:"1", kind:"chat", origin:"other", direction:"incoming",
      actorKey:"p1", recipientKey:"me", accountKey:"me", chatKey:"c1", ref:"msg:"+nativeId, text,
      occurredAt:b.clock.now(), receivedAt:b.clock.now(), ...more };
  };
  const add = (mail: Mail, f: ChatFact) => recordFacts(b.core.store,[f],{inboxIds:[mail.id]})[0];
  return { words, at, plug, fact, add };
}
const setup = async () => {
  const c = channel();
  b = await bench();
  b.core.plug(c.plug);
  b.swap({packages:[c.plug]});
  const turn = await b.turn("other","开发的任务你加一下",{name:"甲"});
  const mail = turn.mails[0];
  // 模拟有稳定账号的聊天渠道。
  const fact = (key:string, text:string, more:Partial<ChatFact>={})=> c.fact(key,text,{actorKey:"甲",...more});
  const first = c.add(mail,fact("m1",mail.body));
  b.core.store.run("update inbox set route='wake',sender=? where id=?","test-chat:甲",mail.id);
  mail.sender="test-chat:甲";
  const use = async (name:string, args:object) => {
    const tool=buildTools(b.core).find(t=>t.name===name)!;
    const got=await tool.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    expect(JSON.stringify(got.content)).not.toContain("没做");
  };
  const api=await import("./firstRequest.ts");
  const mark=(ids=[first]) => api.markFirstRequests(b.core,mail,ids);
  const finish=() => {
    b.core.store.tx(()=>{ b.core.inbox.done([mail.id]);api.finishFirstRequests(b.core,turn); });
    b.core.loop.current=undefined;
  };
  const next=()=>api.nextFirstMails(b.core);
  return { ...c, fact, turn, mail, first, use, mark, finish, next, api };
};

test("R17 首封明确委托没落地，不必等第二句催办，仍按原人原信办，补看只一次",async()=>{
  const c=channel(), original="开发的任务你加一下";
  const f=await fauxBrain([
    say(""), context=>{
      expect(JSON.stringify(context.messages)).toContain("首次委托");
      return say([call("update_matter",{sourceId:1,operation:"track",goal:"登记开发",reason:"同事委托"})], {stopReason:"toolUse"});
    },say([call("save_todo",{sourceId:1,title:"登记开发",want:"登记开发",next:"do_now",next_step:"核实范围"})],{stopReason:"toolUse"}),say(""),
  ]);
  const sorter:Sorter=async letters=>new Map(letters.map(l=>[l.id,{to:"wake" as const,why:"业务请求",work:[1]}]));
  b=await bench({brain:f.brain,sorter});
  b.core.plug(c.plug);
  const request=c.fact("r1",original);
  const [e]=recordFacts(b.core.store,[request]);
  expect(e).toBe(1);
  b.core.deliver({who:"other",key:"test-chat:r1",name:"甲",channel:"单聊",sender:"test-chat:p1",body:original,sourceRefs:[request]});
  await b.core.idle();
  expect(b.core.store.all("select title,by_owner from todos")).toEqual([{title:"登记开发",by_owner:0}]);
  expect(b.core.store.all("select who,sender,tries,state from inbox")).toEqual([{who:"other",sender:"test-chat:p1",tries:2,state:"done"}]);
  expect(b.core.gate.open()).toEqual([]);
  expect(b.core.store.all("select * from conversation")).toEqual([]);
  expect(b.world.effects()).toEqual([]);
});

test("有事项无行动也要复核，合批已登记甲不能吞乙，重启和重复分拣不追加第三轮", async()=>{
  const x=await setup();
  const second=x.add(x.mail,x.fact("m2","再登记文档"));
  x.mark([x.first,second,second]);
  for(const sourceId of [x.first,second]) await x.use("update_matter",{sourceId,operation:"track",goal:"项目"+sourceId,reason:"核对原话"});
  await x.use("save_todo",{sourceId:x.first,title:"甲",want:"甲",next:"do_now",next_step:"排单"});
  x.finish();
  await b.reboot();
  const [again]=x.next();
  expect(again).toMatchObject({id:x.mail.id,who:"other",sender:x.mail.sender});
  expect(again.note).toContain("E"+second);
  expect(again.note).not.toContain("E"+x.first);
  b.core.inbox.take([again.id]);b.core.inbox.read([again.id]);
  x.mark([x.first,second]);
  x.finish();
  expect(x.next().filter(m=>m.who==="other")).toEqual([]);
  expect(b.core.store.get("select state from inbox where id=?",x.mail.id)?.state).toBe("done");
  expect(b.core.store.all("select * from todos")).toHaveLength(1);
  expect(b.core.store.all("select * from jobs")).toEqual([]);
});

for(const mode of ["未点名","外来原件","明确略过","定时跟进","已派工","已有批准卡","本人接手","改口","撤回","失权","全停"] as const)
test("已处理或权限失效不重开首封委托 "+mode, async()=>{
  const x=await setup();
  if(mode==="未点名")x.at.audience="group";
  if(mode==="外来原件") x.mark(recordFacts(b.core.store,[x.fact("else","别人的请求")]));
  else x.mark();
  if(mode==="明确略过")await x.use("update_matter",{sourceId:x.first,operation:"ignore",reason:"已有人处理"});
  if(mode==="定时跟进")await x.use("update_matter",{sourceId:x.first,operation:"track",goal:"登记开发",reason:"约明天核对",checkAt:"2027-03-09 14:00"});
  if(mode==="已派工")await x.use("job_research",{task:"确认开发范围"});
  if(mode==="已有批准卡")await x.use("job_code",{task:"按交代修改"});
  x.finish();
  if(mode==="本人接手")recordFacts(b.core.store,[x.fact("owner","我来处理",{origin:"owner",direction:"outgoing",actorKey:"me",recipientKey:"甲"})]);
  if(mode==="改口")recordFacts(b.core.store,[x.fact("m3","先别做了")]);
  if(mode==="撤回")b.core.store.run("update source_events set unavailable='deleted' where id=?",x.first);
  if(mode==="失权")x.words.clear();
  if(mode==="全停")await b.core.pressStop("all");
  expect(x.next()).toEqual([]);
  expect(b.core.inbox.unfinished()).toBe(0);
});

test("主人插话中断不能抢走补看预算；主人先办并拒绝旧委托继续",async()=>{
  const x=await setup();
  x.mark();
  x.turn.void="主人插话";
  b.core.inbox.putBack([x.mail.id]);
  x.api.finishFirstRequests(b.core,x.turn);
  expect(x.next()[0].note).toBeFalsy();
  x.turn.void=undefined;
  b.core.inbox.take([x.mail.id]);
  x.finish();
  const owner=b.core.inbox.put({who:"owner",name:"主人",channel:"网页",body:"这件事我自己来"})!;
  expect(x.next().map(m=>m.id)).toEqual([owner]);
  b.core.inbox.done([owner]);
  expect(x.next()).toEqual([]);
});

test("R06 同一人在同一轮投来两封独立委托，不把后一封当成前一封的改口", async()=>{
  const x=await setup();
  const other=b.core.inbox.put({who:"other",sender:x.mail.sender!,name:x.mail.name,channel:x.mail.channel,body:"另外改文档"})!;
  b.core.store.run("update inbox set route='wake' where id=?",other);
  const mail=b.core.store.get<Mail>("select * from inbox where id=?",other)!;
  const second=x.add(mail,x.fact("separate",mail.body));
  x.mark();
  x.api.markFirstRequests(b.core,mail,[second]);
  b.core.inbox.take([other]);b.core.inbox.read([other]);
  x.turn.mails.push(mail);
  b.core.inbox.done([other]);
  x.finish();
  expect(x.next().map(m=>m.id)).toEqual([x.mail.id,other]);
});

test("R19 冷启动时未连上原账号，不读旧信也不丢补查，重连后只用原发件人",async()=>{
  const x=await setup();
  x.mark(); x.finish();
  x.words.clear();
  await b.reboot();
  const {scanCommitments,nextCommitmentAt}=await import("./index.ts");
  expect(x.next().some(m=>m.who==="other")).toBe(false);
  expect(b.core.inbox.unfinished()).toBe(0);
  expect(nextCommitmentAt(b.core)).toBe(b.clock.now()+15_000);
  x.words.set("m1",x.mail.body);
  b.clock.set(b.clock.now()+60_000);
  scanCommitments(b.core);scanCommitments(b.core);
  const [mail]=x.next();
  expect(mail).toMatchObject({id:x.mail.id,who:"other",sender:x.mail.sender});
  expect(mail.note).toContain("首次委托");
  b.core.inbox.take([mail.id]);b.core.inbox.read([mail.id]);
  x.finish();
  scanCommitments(b.core);
  expect(x.next()).toEqual([]);
});

test("R07 暂时离线时主人全停，恢复之后不能把旧委托重新排入队列",async()=>{
  const x=await setup();
  x.mark();x.finish();
  x.words.clear();
  expect(x.next()).toEqual([]);
  await b.core.pressStop("all");
  x.words.set("m1",x.mail.body);
  b.clock.set(b.clock.now()+60_000);
  const {scanCommitments}=await import("./index.ts");
  scanCommitments(b.core);
  expect(x.next()).toEqual([]);
});
