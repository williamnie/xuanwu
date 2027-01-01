import { test, expect, afterEach } from "bun:test";
import { bench, type Bench } from "../../exam/bench.ts";
import { MINUTE } from "../../clock.ts";
import type { Mail } from "../../inbox.ts";
import type { ChatFact } from "../../matters/contracts.ts";
import { recordFacts } from "../../matters/store.ts";
import { updateMatter } from "../../matters/update.ts";
import { settle } from "../../matters/lifecycle.ts";
import type { Turn } from "../../turn.ts";
import { segments } from "../chat/evidence.ts";
import { commitmentContext, scanCommitments } from "./index.ts";

let b: Bench;
afterEach(() => b?.dispose());

const first="制作中分享没有实时呈现";
const second="制作完成后回放进度和状态不对";

test("序号可以标明验收点，不拆时间、版本和链接",()=>{
  expect(segments("1: "+first+" 2: "+second)?.map(s=>s.id)).toEqual(["1","2"]);
  expect(segments("1、"+first+"2、"+second)?.map(s=>s.id)).toEqual(["1","2"]);
  expect(segments("1:10 发布 2:30 复查 1.2 2.3 https://a.invalid/1:abc/2:def")).toBeUndefined();
});

async function setup(explicit=true, body="1: "+first+"。2: "+second, goal="修复实时画面") {
  const text=new Map([["ask",body]]);
  b=await bench();
  const {core,clock}=b,db=core.store;
  core.plug({id:"chat-test",actions:[],matterText:(_s,a,k)=>a==="me"?text.get(k):undefined,matterAudience:()=>"direct"});
  const turn=await b.turn("other",body);
  const fact:ChatFact={v:1,source:"chat-test",accountKey:"me",nativeId:"ask",revision:"1",chatKey:"c",
    kind:"chat",direction:"incoming",origin:"other",actorKey:"p",recipientKey:"me",text:body,occurredAt:clock.now(),receivedAt:clock.now(),
    ref:"msg:ask",segments:segments(body)};
  const [sourceId]=recordFacts(db,[fact],{inboxIds:[turn.mails[0].id]});
  updateMatter(core,turn,{operation:"track",sourceId,segmentId:explicit?"1":undefined,goal,reason:"只处理第一项"});
  b.end();
  const mid=db.get("select canonical_id from matter_refs")!.canonical_id;
  const scan=()=>{
    clock.set(clock.now()+11*MINUTE);scanCommitments(core);
    const m=db.get<Mail>("select * from inbox where channel='承诺复查' and state='new'")!;
    if(!m)return;
    core.inbox.take([m.id]); core.inbox.read([m.id]);
    const t:Turn={id:core.journal.newTurn("检查遗漏"),name:m.name,channel:m.channel,from:"self",mails:[m],followsUp:false,did:[],tools:0,startedAt:clock.now()};
    core.loop.current=t;
    return {t,summary:commitmentContext(core,t)};
  };
  return {core,db,fact,sourceId,mid,scan,text};
}

for(const explicit of [true,false])test("同一原件第一项已经接单，仍独立复核第二项，重复补录不增项 "+explicit,async()=>{
  const {core,db,sourceId,mid,scan}=await setup(explicit);
  const review=scan();
  expect(review).toBeDefined();
  expect(review!.summary).toContain(second);
  expect(review!.summary).toContain("修复实时画面");
  expect(review!.summary).toContain('"segmentId":"2"');
  const args={operation:"track" as const,sourceId,matterId:mid,rev:1,segmentId:"2",goal:"修复回放进度",reason:"尚无覆盖"};
  updateMatter(core,review!.t,args);
  updateMatter(core,review!.t,args);
  expect(db.all("select deliverable,progress from matter_obligations order by rowid")).toEqual([
    {deliverable:"修复实时画面",progress:"pending"},{deliverable:"修复回放进度",progress:"pending"}]);
  expect(db.get("select due_at from matter_obligations where segment_id='2'")!.due_at).toBeGreaterThan(b.clock.now());
  expect(db.all("select id from grants")).toHaveLength(0);
  expect(db.all("select id from jobs")).toHaveLength(0);
  expect(db.all("select id from todos")).toHaveLength(0);
});

test("第一项核销后不代表整件办完，明确只为背景的另一段可单独略过",async()=>{
  const {core,db,sourceId,mid,scan}=await setup(true,"1: "+first+"。2: 以上截图只是页面参考。");
  db.run("update matter_obligations set progress='notified'");
  settle(db,mid);
  expect(db.get("select state from matters")!.state).toBe("open");
  const review=scan()!;
  expect(review.summary).toContain("notified");
  updateMatter(core,review.t,{operation:"ignore",sourceId,matterId:mid,rev:1,segmentId:"2",reason:"只说明背景"});
  expect(db.get("select state from matters")!.state).toBe("closed");
  expect(db.get("select progress from matter_obligations")!.progress).toBe("notified");
  expect(db.get("select analysis from source_events")!.analysis).toBe("attached");
});

test("范围复核时已经撤回/改版，旧批次不能继续添新责任",async()=>{
  const {db,sourceId,core,mid,scan}=await setup();
  const review=scan()!;
  expect(review).toBeDefined();
  db.run("update matters set rev=rev+1");
  expect(commitmentContext(core,review.t)).not.toContain(second);
  expect(()=>updateMatter(core,review.t,{operation:"track",goal:"新增",sourceId,matterId:mid,rev:1,segmentId:"2",reason:"核对"})).toThrow();
  expect(db.all("select * from matter_obligations")).toHaveLength(1);
});

test("原任务已暂停、原件已失权和撤回均不再暴露",async()=>{
  const {db,text,core,scan}=await setup();
  db.run("update matters set state='paused'");
  expect(scan()).toBeUndefined();
  db.run("update matters set state='open'");
  const review=scan()!;
  expect(review).toBeDefined();
  text.delete("ask");
  expect(commitmentContext(core,review.t)).not.toContain(second);
  text.set("ask","1: "+first+"。2: "+second);
  db.run("update source_events set unavailable='deleted'");
  expect(commitmentContext(core,review.t)).not.toContain(second);
});

for(const informational of [true,false])test("同一原件两项共用环境，J1 只跟 T1，指定另一责任也不得串用。只要核对的查完算交付，要修的不算 "+informational,async()=>{
  const {core,db,sourceId,mid,scan}=await (informational ? setup(true,"1: 核对制作中分享的实时画面。2: 核对制作完成后的回放进度","核对实时画面") : setup());
  const {linkMatter}=await import("../../matters/store.ts");
  const {acceptDelivery}=await import("../../matters/delivery.ts");
  const review=scan()!;
  updateMatter(core,review.t,{operation:"track",sourceId,matterId:mid,rev:1,segmentId:"2",goal:"回放",reason:"补录"});
  const origin=db.get<Mail>("select * from inbox where who='other'")!;
  const rows=db.all("select id from matter_obligations order by rowid");
  const tid=b.todo(false,"改实时画面");
  const now=core.clock.now();
  const job=db.insert("jobs",{kind:"research",task:"核实实时画面",todo:tid,state:"done",result:"核实完成",by_owner:0,started_at:now,ended_at:now});
  for (const [type,entityId,role] of [["inbox",origin.id,"owner"],["todo",tid,"owner"],["job",job,"owner"],["obligation_todo",tid,rows[0].id]] as const)
    linkMatter(db,mid,{type,entityId:String(entityId),role,fromRev:1});
  expect(acceptDelivery(core,{origin,job,todo:tid,obligationId:rows[1].id})).toBeUndefined();
  expect(acceptDelivery(core,{origin,job,todo:tid})).toBe(informational ? rows[0].id : undefined);
  expect(db.all("select progress from matter_obligations order by rowid")).toEqual([{progress:informational?"delivered":"pending"},{progress:"pending"}]);
  // J1 只办 T1。没核实的结果不能拟给它，更不能改挂到另一项上。
  const {prepareDraft}=await import("../../matters/delivery.ts");
  for(const obligationId of [rows[1].id,...(informational?[]:[rows[0].id,undefined])])
    for(const text of ["第一项还在排查，进展再同步。","测试环境上线了。"])
      expect(()=>prepareDraft(core,{origin,job,todo:tid,obligationId},text)).toThrow();
  expect(db.all("select * from matter_outbox")).toEqual([]);
});

test("已有任务的复核不能用另一个文案给同一分句重复登记，不能批准原任务自动扩项",async()=>{
  const {db,core,sourceId,mid,scan}=await setup();
  const review=scan()!;
  expect(()=>updateMatter(core,review.t,{operation:"track",sourceId,matterId:mid,rev:1,segmentId:"1",goal:"另一种实时画面措辞",reason:"重试"})).toThrow();
  expect(()=>updateMatter(core,review.t,{operation:"track",sourceId,matterId:mid,rev:1,goal:"无明确分句",reason:"重试"})).toThrow();
  expect(()=>updateMatter(core,review.t,{operation:"track",sourceId,matterId:mid,rev:1,segmentId:"2",goal:"修复实时画面",reason:"跨分句借用"})).toThrow();
  expect(db.all("select id from matter_obligations")).toHaveLength(1);
});

test("旧原件重放只补位置信息，不会篡改旧引用或被判冲突",async()=>{
  const {db,core,fact,sourceId,scan}=await setup(false);
  db.run("delete from matter_links where entity_type in ('scope_note','scope_point')");
  db.run("delete from source_parts where source_id=?",sourceId);
  expect(core.chain.receive({...fact,segments:segments(fact.text)})).toBe(false);
  expect(db.all("select id from source_events")).toHaveLength(1);
  expect(db.get("select conflict from knowledge_sources")!.conflict).toBe(0);
  expect(scan()?.summary).toContain(second);
});

async function unclaimed(text:string, audience:"addressed"|"group"|"direct"="addressed") {
  b=await bench();
  const {core,clock}=b,db=core.store;
  core.plug({id:"chat-test",actions:[],matterText:()=>text,matterAudience:()=>audience});
  const turn=await b.turn("other",text);
  const f:ChatFact={v:1,source:"chat-test",accountKey:"me",nativeId:"ask",revision:"1",chatKey:"c",kind:"chat",direction:"incoming",
    origin:"other",actorKey:"p",recipientKey:"me",text,occurredAt:clock.now(),receivedAt:clock.now(),ref:"msg:ask",segments:segments(text)};
  core.chain.receive(f);
  core.chain.associate(turn.mails[0].id,[f]);
  const sourceId=db.get("select id from source_events")!.id;
  const scan=()=>{
    b.end();
    clock.set(clock.now()+11*MINUTE);scanCommitments(core);
    const mail=db.get<Mail>("select * from inbox where channel='承诺复查' and state='new'")!;
    expect(mail).toBeDefined();
    core.inbox.take([mail.id]); core.inbox.read([mail.id]);
    const t:Turn={id:core.journal.newTurn("复核"),name:mail.name,channel:mail.channel,from:"self",mails:[mail],followsUp:false,did:[],tools:0,startedAt:clock.now()};
    core.loop.current=t;
    return {t,summary:commitmentContext(core,t)};
  };
  return {core,db,f,turn,sourceId,scan};
}
const two="1: 制作中分享页看不到鼠标和实时进度 2: 制作后回放状态错乱，第二个视频直接跳到完成态";
for(const ignore of [true,false])test("有明确当事人的两个故障，尚未建单的原件也须逐项核实 "+ignore,async()=>{
  const {db,core,f,sourceId,turn,scan}=await unclaimed(two);
  if (ignore) {
    const skip={sourceId,operation:"ignore" as const,reason:"只是描述两个场景，未另行委托"};
    expect(()=>updateMatter(core,turn,{...skip,segmentId:"1"})).toThrow();
    expect(()=>updateMatter(core,turn,skip)).toThrow();
  }
  expect(db.get("select analysis from source_events")!.analysis).toBe("attached");
  const {canonical_id:mid}=db.get("select canonical_id from matter_refs")!;
  if (ignore) expect(()=>updateMatter(core,turn,{sourceId,matterId:mid,rev:1,segmentId:"2",operation:"ignore",reason:"没有授权派单"})).toThrow();
  core.chain.receive(f);
  const {summary,t}=scan();
  for(const segmentId of ["1","2"]){
    expect(summary).toContain('"segmentId":"'+segmentId+'"');
    updateMatter(core,t,{operation:"track",sourceId,matterId:mid,rev:1,segmentId,goal:segmentId==="1"?first:second,reason:"需查证"});
  }
  expect(db.all("select * from matter_obligations where progress='pending' and due_at>?",b.clock.now())).toHaveLength(2);
  expect(db.all("select id from grants")).toHaveLength(0);
  expect(db.all("select id from jobs")).toHaveLength(0);
  expect(db.all("select id from todos")).toHaveLength(0);
});
test("真正的说明和引用的旧问题均可略过，不凭内容把别人的事接过来",async()=>{
  const {db,core,turn,sourceId}=await unclaimed("1: 已知信息 2: 对照图片\n> 引用 同事："+two);
  updateMatter(core,turn,{sourceId,operation:"ignore",reason:"对照材料"});
  expect(db.get("select analysis from source_events")!.analysis).toBe("ignored");
  expect(db.all("select * from matters")).toHaveLength(0);
});
test("没有定向点名的群聊不自动建立核对事项",async()=>{
  const {db,core,turn,sourceId}=await unclaimed(two,"group");
  updateMatter(core,turn,{sourceId,operation:"ignore",reason:"另一个人负责"});
  expect(db.all("select * from matters")).toHaveLength(0);
});

for(const line of [
  "1: 今天没有安排会议 2: 明天没有安排培训",
  "1、制作现在没有问题。2、回放已确认恢复正常，之前错乱也已修复",
  "1: 这两图是报错前后的示例，已修复 2: 这是状态异常记录，已同意无需再查",
]) test("普通编号信息或已经解决的举例可排除 "+line,async()=>{
  const {db,core,turn,sourceId}=await unclaimed(line);
  updateMatter(core,turn,{sourceId,operation:"ignore",reason:"只有背景"});
  expect(db.all("select * from matters")).toHaveLength(0);
});

test("一个目标加致谢不触发额外分句巡视",async()=>{
  const {scan}=await setup(true,"请把页面调整到左侧。谢谢！");
  expect(scan()).toBeUndefined();
});

test("有明确故障时主脑首轮就能看见范围核对入口和两个分句，不用等背景补查",async()=>{
  const {core,turn}=await unclaimed(two);
  const lines=core.chain.context(turn).join("\n");
  expect(lines).toContain("逐项核实");
  expect(lines).toContain("segmentId");
  expect(lines).toContain("1、2");
});

test("未重新编号的旧版引用重放也能补分句且保留引用",async()=>{
  const {db,core,fact,sourceId,scan}=await setup(false);
  const old=JSON.stringify({source:"chat-test",kind:"chat",accountKey:"me",nativeId:"parent",revision:"1"});
  db.run("delete from matter_links where entity_type in ('scope_note','scope_point')");
  db.run("update source_parts set segments=null,reply_to=? where source_id=?",old,sourceId);
  core.chain.receive(fact);
  expect(db.get("select reply_to from source_parts where source_id=?",sourceId)!.reply_to).toBe(old);
  expect(scan()?.summary).toContain(second);
});

test("补充的复核计划不能覆盖先前更早的复查",async()=>{
  const {db,core,sourceId,mid,scan}=await setup();
  const soon=b.clock.now()+20*MINUTE;
  db.run("update matters set next_at=?,next_ref='先核实第一项'",soon);
  const t=scan()!.t;
  updateMatter(core,t,{operation:"track",sourceId,matterId:mid,rev:1,segmentId:"2",goal:"修复回放",reason:"补记第二项",checkAt:"2027-03-10 10:00"});
  expect(db.get("select next_at from matters")!.next_at).toBe(soon);
});

for(const [raw,secondPart] of [
  ["请部署甲到 DEV。请部署乙到 TEST。","部署乙到 TEST"],
  ["帮忙核实活动规则。修复支付页异常。","修复支付页异常"],
  ["分享中应显示实时位置。回放必须从首帧开始。","回放必须从首帧开始"],
  ["验收标准：启动用时小于一秒。进度与作者端一致。","进度与作者端一致"],
  ["Please deploy alpha to DEV.\nPlease deploy beta to TEST.","deploy beta to TEST"],
] as const)test("未编号的两项请求或验收标准不能凭第一项通知自动结单 "+raw,async()=>{
  const {db,mid,scan}=await setup(true,raw);
  db.run("update matter_obligations set progress='notified'");
  settle(db,mid);
  expect(db.get("select state from matters")!.state).toBe("open");
  const next=scan();
  expect(next?.summary).toContain('"segmentId":"2"');
  expect(next?.summary).toContain(secondPart);
  expect(db.all("select id from jobs")).toHaveLength(0);
});

for (const raw of ["请部署甲到 DEV。测试环境是给运营用的。","请修复支付页。上一版已经部署到测试环境。","请核实这个问题。附件是截图。"]) {
  test("任务带背景说明可正常核销 "+raw,async()=>{
    const {db,mid,scan}=await setup(true,raw);
    db.run("update matter_obligations set progress='notified'");
    settle(db,mid);
    expect(db.get("select state from matters")!.state).toBe("closed");
    expect(scan()).toBeUndefined();
  });
}

test("未指定分句但实际任务已逐项写明两条验收标准，复查不能重复登记或凭此自动验收",async()=>{
  const a="显示鼠标位置",z="回放严格按序";
  const {db,core,mid,scan,sourceId}=await setup(false,"请"+a+"。请"+z+"。");
  const {linkMatter}=await import("../../matters/store.ts");
  const oid=db.get("select id from matter_obligations")!.id;
  const tid=b.todo(false,"按需求"+a+"，并确保"+z);
  db.run("update matter_obligations set deliverable=?,deliverable_key=?",a+"，"+z,a+"，"+z);
  for (const [type,role] of [["todo","owner"],["obligation_todo",oid]] as const)
    linkMatter(db,mid,{type,role,entityId:String(tid),fromRev:1});
  const review=scan()!;
  expect(review.summary).toContain("T"+tid);
  for(const [segmentId,goal]of [["1",a],["2",z]])
    expect(updateMatter(core,review.t,{sourceId,operation:"track",matterId:mid,rev:1,segmentId,goal,reason:"核对两个目标"})).toContain("沿用");
  expect(db.all("select id,progress from matter_obligations")).toEqual([{id:oid,progress:"pending"}]);
  expect(db.all("select id from todos")).toHaveLength(1);
  expect(db.all("select id from jobs")).toHaveLength(0);
  expect(db.all("select id from grants")).toHaveLength(0);
});

test("已有任务只明确包含第一项时，不能凭大标题吞掉第二项",async()=>{
  const {db,core,mid,scan,sourceId}=await setup(false,"请显示鼠标位置。请回放严格按序。");
  const {linkMatter}=await import("../../matters/store.ts");
  const oid=db.get("select id from matter_obligations")!.id,tid=b.todo(false,"显示鼠标位置，回放严格按序");
  db.run("update todos set want='只处理实时画面'");
  db.run("update matter_obligations set deliverable='显示鼠标位置，回放严格按序'");
  for(const [type,role] of [["todo","owner"],["obligation_todo",oid]] as const)
    linkMatter(db,mid,{type,role,entityId:String(tid),fromRev:1});
  const review=scan()!;
  updateMatter(core,review.t,{sourceId,operation:"track",matterId:mid,rev:1,segmentId:"2",goal:"回放严格按序",reason:"目标不同"});
  expect(db.all("select id from matter_obligations")).toHaveLength(2);
});
