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
const body="1: "+first+"。2: "+second;

test("序号可以标明验收点，不拆时间、版本和链接",()=>{
  expect(segments("1: "+first+" 2: "+second)?.map(s=>s.id)).toEqual(["1","2"]);
  expect(segments("1、"+first+"2、"+second)?.map(s=>s.id)).toEqual(["1","2"]);
  expect(segments("1:10 发布 2:30 复查 1.2 2.3 https://a.invalid/1:abc/2:def")).toBeUndefined();
});

async function setup(explicit=true) {
  const text=new Map([["ask",body]]);
  b=await bench();
  const {core,clock}=b,db=core.store;
  core.plug({id:"chat-test",actions:[],matterText:(_s,a,k)=>a==="me"?text.get(k):undefined,matterAudience:()=>"direct"});
  const turn=await b.turn("other",body);
  const fact:ChatFact={v:1,source:"chat-test",accountKey:"me",nativeId:"ask",revision:"1",chatKey:"c",
    kind:"chat",direction:"incoming",origin:"other",actorKey:"p",recipientKey:"me",text:body,occurredAt:clock.now(),receivedAt:clock.now(),
    ref:"msg:ask",segments:segments(body)};
  const [sourceId]=recordFacts(db,[fact],{inboxIds:[turn.mails[0].id]});
  updateMatter(core,turn,{operation:"track",sourceId,segmentId:explicit?"1":undefined,goal:"修复实时画面",reason:"只处理第一项"});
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
  const {core,db,sourceId,mid,scan}=await setup();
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
  text.set("ask",body);
  db.run("update source_events set unavailable='deleted'");
  expect(commitmentContext(core,review.t)).not.toContain(second);
});

test("同一原件两项共用环境，验收 J1 只跟 T1，指定另一责任也不得串用",async()=>{
  const {core,db,sourceId,mid,scan}=await setup();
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
  expect(acceptDelivery(core,{origin,job,todo:tid})).toBe(rows[0].id);
  expect(db.all("select progress from matter_obligations order by rowid")).toEqual([{progress:"delivered"},{progress:"pending"}]);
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
  expect(core.chain.receive({...fact,segments:segments(body)})).toBe(false);
  expect(db.all("select id from source_events")).toHaveLength(1);
  expect(db.get("select conflict from knowledge_sources")!.conflict).toBe(0);
  expect(scan()?.summary).toContain(second);
});
