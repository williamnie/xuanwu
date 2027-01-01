import {afterEach,expect,test} from "bun:test";
import {bench,type Bench} from "../exam/bench.ts";
import {visibleHistory} from "../knowledge/visibility.ts";
import type {ChatFact} from "../matters/contracts.ts";
import {recordFacts} from "../matters/store.ts";
import {evidence} from "../matters/sources.ts";
import type {Sorter,To,Unsorted} from "../sort.ts";

let b:Bench;
afterEach(()=>b?.dispose());

async function fixture(sorter?:Sorter,route:To="keep"){
  const cache = new Map<string,string>(), seen: Unsorted[] = [];
  b=await bench({sorter: async (batch,desk,signal)=>{
    seen.push(...batch);
    return sorter ? sorter(batch,desk,signal) :
      new Map(batch.map(row=>[row.id,{to:route,why:"演练"}]));
  }});
  const {core,clock}=b, db=core.store;
  core.loop.kick=()=>{}; // 只检验到交给主脑之前的本地信箱。
  core.plug({id:"dingtalk",actions:[],matterAudience:()=>"direct",matterText:(_,account,id)=>
    account==="mine" ? cache.get(id):undefined});
  function mail(name:string,body:string,reply?:string){
    const one=(id:string,text:string,own=false):ChatFact=>({
      source:"dingtalk",accountKey:"mine",nativeId:id,revision:"1",v:1,kind:"chat",ref:"r-"+id,
      direction:own?"outgoing":"incoming",origin:own?"owner":"other",chatKey:"c1",
      actorKey:own?"mine":"peer",recipientKey:own?"peer":"mine",text,
      occurredAt:clock.now(),receivedAt:clock.now(),
    });
    const facts=[one(name,body),...(reply?[one(name+"-reply",reply,true)]:[])];
    for (const f of facts) cache.set(f.nativeId,f.text);
    recordFacts(db,facts);
    core.deliver({who:"other",sender:"dingtalk:peer",name:"甲",key:name,channel:"会话",body,note:reply,sourceRefs:facts.map(f=>evidence(f))});
    return db.get("select id from inbox where key=?",name)!.id as number;
  }
  function advance(seconds:number){
    clock.set(clock.now()+seconds*1000);core.sorting.kick();
    return core.sorting.idle();
  }
  const row=(id:number)=>db.get("select * from inbox where id=?",id)!;
  return {core,db,clock,cache,seen,mail,advance,row};
}

test("当前批次有一条本人原件失权，整封不送模型；后面的真信先分，恢复后只补一次",async()=>{
  const x=await fixture();
  const early=x.mail("early","前面的话","只在原会话可见");
  x.cache.delete("early-reply");
  const last=x.mail("last","可以分拣");
  await x.core.sorting.idle();
  expect(x.seen.map(r=>r.id)).toEqual([last]);
  expect(JSON.stringify(x.seen)).not.toMatch(/前面的话|只在原会话可见/);
  expect(x.row(early).route).toBeNull();
  expect(x.core.sorting.nextAt()).toBeGreaterThan(x.clock.now());
  x.cache.set("early-reply","只在原会话可见");
  await x.advance(600); await x.advance(600);
  expect(x.seen.map(r=>r.id)).toEqual([last,early]);
  expect(x.row(early)).toMatchObject({state:"done",route:"keep"});
});

test("失权发生在模型调用中，丢弃迟到的去向和理由，重连才重新分",async()=>{
  let pending!:()=>void;
  const waiting=new Promise<void>(done=>pending=done);
  let count=0;
  const x=await fixture(async rows=>{
    const first=++count===1;
    if(first)await waiting;
    return new Map(rows.map(row=>[row.id,{to:first?"wake":"keep",why:first?"过期原文":"恢复"}]));
  });
  const id=x.mail("gone","待核查的消息");
  await Promise.resolve();
  expect(count).toBe(1);
  x.cache.clear(); pending(); await x.core.sorting.idle();
  expect(x.row(id).route).toBeNull();
  expect(x.db.get("select 1 from journal where instr(text,'过期原文')")).toBeUndefined();
  x.cache.set("gone","待核查的消息"); await x.advance(600);
  expect(x.row(id)).toMatchObject({route:"keep",why:"恢复"});
});

test("分拣故障后撤回，第二次不再发原话，也不能经无来源的降级信送出",async()=>{
  const x=await fixture(async ()=>{throw Error("离线");});
  const id=x.mail("recalled","已撤回的原话");
  await x.core.sorting.idle();
  x.db.run("update source_events set unavailable='deleted' where native_id='recalled'");
  await x.advance(11);
  expect(x.seen).toHaveLength(1);
  expect(x.row(id)).toMatchObject({state:"done",route:null});
  expect(x.db.all("select * from inbox where name='分拣'")).toHaveLength(0);
  expect(x.core.sorting.nextAt()).toBeUndefined();
});

test("同一批超出二十封失联，不能阻塞正常来信，也不持续空转",async()=>{
  const x=await fixture();
  for(let i=0;i<23;i++)x.mail("q"+i,"无法核对的内容");
  x.cache.clear();
  const last=x.mail("latest","有效内容");
  await x.core.sorting.idle();
  expect(x.seen.map(r=>r.id)).toEqual([last]);
  for(let i=0;i<12;i++)await x.advance(600);
  expect(x.seen).toHaveLength(1);
  x.cache.set("q3","无法核对的内容");await x.advance(600);
  expect(x.seen.map(r=>r.id)).toEqual([last,4]);
});

test("失权原件不能进入汇报或手动唤醒；恢复后按原信汇报，之后撤回也能溯源",async()=>{
  const x=await fixture(undefined,"report");
  const first=x.mail("a","甲的原话"), second=x.mail("b","乙的原话");
  await x.core.sorting.idle();
  x.cache.delete("a");
  expect(()=>x.core.sorting.wake(first)).toThrow();
  x.core.sorting.report("am");
  const report=x.db.get("select * from inbox where key='report:am'")!;
  expect(report.body).toContain("乙的原话");
  expect(report.body).not.toContain("甲的原话");
  expect(x.row(second).route).toBe("reported");
  expect(x.row(first).route).toBe("report");
  x.cache.delete("b");
  expect(visibleHistory(x.core,"inbox",report.id)).toBe(false);
  x.cache.set("a","甲的原话"); x.core.sorting.report("pm");
  expect(x.db.get("select body from inbox where key='report:pm'")?.body).toContain("甲的原话");
});

test("已绑定原件的降级仍使用原始身份，不能变成系统指令或绕过撤回",async()=>{
  const x=await fixture(async()=>{throw Error("离线");});
  const id=x.mail("a","外部话语");
  await x.core.sorting.idle();await x.advance(11);
  expect(x.row(id)).toMatchObject({state:"new",route:"wake",sender:"dingtalk:peer",who:"other"});
  expect(x.db.all("select * from inbox where who='feed'")).toHaveLength(0);
  x.cache.clear();
  expect(visibleHistory(x.core,"inbox",id)).toBe(false);
});

test("失权后查最近来信和人名统计也不可见，不把身份留给下一轮",async()=>{
  const x=await fixture();
  const first=x.mail("a","已失权正文");
  await x.core.sorting.idle();
  x.cache.clear();
  expect(x.core.sorting.list().map(r=>r.id)).not.toContain(first);
  expect(x.core.sorting.today(0)).toEqual([]);
  x.cache.set("a","已失权正文");
  expect(x.core.sorting.list().map(r=>r.id)).toEqual([first]);
});

test("暂时无原件时重启，仍只在原账号恢复后分一次",async()=>{
  const x=await fixture();
  const id=x.mail("later","重连可见");
  x.cache.clear();
  await x.core.sorting.idle();
  expect(x.seen).toHaveLength(0);
  await b.reboot();
  await b.core.sorting.idle();
  expect(x.seen).toHaveLength(0);
  b.core.plug({id:"dingtalk",actions:[],matterAudience:()=>"direct",matterText:(_,a,key)=>a==="mine"?x.cache.get(key):undefined});
  x.cache.set("later","重连可见");
  x.clock.set(x.clock.now()+610_000); b.core.sorting.kick();await b.core.sorting.idle();
  expect(x.seen.map(r=>r.id)).toEqual([id]);
  expect(b.core.store.get("select route from inbox where id=?",id)?.route).toBe("keep");
});

test("汇报超过四十封，不能把还没提供过的原件标成已汇报",async()=>{
  const x=await fixture(undefined,"report");
  for(let i=0;i<41;i++)x.mail("msg"+i,"汇报 "+i);
  await x.core.sorting.idle();
  x.core.sorting.report("a");
  expect(x.db.all("select id from inbox where route='report'")).toHaveLength(1);
  x.core.sorting.report("b");
  expect(x.db.all("select id from inbox where route='report'")).toHaveLength(0);
  expect(x.db.get("select body from inbox where key='report:b'")?.body).toContain("汇报 0");
});
