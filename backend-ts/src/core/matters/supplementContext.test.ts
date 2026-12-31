import {afterEach, expect, test} from "bun:test";
import {bench,type Bench} from "../exam/bench.ts";
import {buildTools} from "../tools.ts";
import {evidence} from "./sources.ts";
import {recordFacts} from "./store.ts";
import type {ChatFact} from "./contracts.ts";

let b: Bench;
afterEach(()=>b?.dispose());
async function fixture(){
  b=await bench();
  const {core}=b,db=core.store, words=new Map<string,string>();
  const pack={id:"sample",actions:[],matterText:(_s:string,_a:string,n:string)=>words.get(n),matterAudience:()=>"addressed" as const};
  core.plug(pack);
  const use=async(name:string,args:object)=>{
    const result=await buildTools(core).find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (result.content[0] as {text:string}).text;
  };
  const say=async (text:string,mine=false,extra:Partial<ChatFact>={})=>{
    b.clock.set(b.clock.now()+1_000);
    const turn=await b.turn(mine?"feed":"other",text,{name:"同名"});
    const mail=turn.mails[0], when=b.clock.now();
    const f:ChatFact={v:1,source:"sample",accountKey:"account",chatKey:"G",actorKey:mine?"self":"peer",
      direction:mine?"outgoing":"incoming",origin:mine?"owner":"other",recipientKey:mine?"peer":"account",
      kind:"chat",nativeId:"msg"+mail.id,revision:"1",occurredAt:when,receivedAt:when,ref:"chat:"+mail.id,text,...extra};
    if(!mine) {mail.sender=f.source+":"+f.actorKey;db.run("update inbox set sender=? where id=?",mail.sender,mail.id);}
    words.set(f.nativeId,text);
    const [id]=recordFacts(db,[f],{inboxIds:[mail.id]});
    return {turn,f,id,mail};
  };
  const old=await say("核对邀请按钮文案");
  const r=await use("update_matter",{operation:"track",sourceId:old.id,goal:"邀请文案",reason:"原委托"});
  const matterId=r.match(/matter:v1:[0-9a-f]+/)![0];
  const oid=db.get("select id from matter_obligations")!.id;
  expect(await use("save_todo",{sourceId:old.id,title:"邀请文案",want:"核对文案",next:"do_now",next_step:"核对"})).toContain("T1");
  const quote=(f:ChatFact)=>({replyTo:evidence(f)});
  const middle=async(extra:Partial<ChatFact>={})=>say("按钮叫什么？",true,{...quote(old.f),...extra});
  const later=async(f:ChatFact,extra:Partial<ChatFact>={})=>say("第二版是“复制邀请码”",false,{...quote(f),...extra});
  const bind=(sourceId:number)=>use("update_matter",{operation:"supplement",sourceId,matterId,obligationId:oid,rev:1,reason:"文案资料"});
  return {core,db,words,say,old,matterId,oid,quote,middle,later,bind,use};
}

test("同一个群，申请人回复主人追问的按钮文案，沿平台双跳引用挂回原任务",async()=>{
  const x=await fixture(), prompt=await x.middle(), msg=await x.later(prompt.f);
  const view=x.core.chain.context(msg.turn).join("\n");
  for (const token of ["相关事项","supplement",'"sourceId":'+msg.id,'"request":"E'+x.old.id+'"','"todo":"T1"',
    '"rev":1','"obligationId":"'+x.oid+'"','"matterId":"'+x.matterId+'"','"following":true']) expect(view).toContain(token);
  expect(await x.bind(msg.id)).toContain("已补充原件");
  expect(x.db.all("select id from todos")).toHaveLength(1);
  expect(x.db.all("select source_id from matter_events order by seq")).toEqual([{source_id:x.old.id},{source_id:msg.id}]);
  expect(x.db.all("select entity_id,role from matter_links where entity_type='supplement'")).toEqual([{entity_id:String(msg.id),role:x.oid}]);
  expect(x.db.all("select id from grants")).toEqual([]);
});

for(const why of ["跨群","跨账号","引用了他人","未核实本人收件人","代发","引用断链","失权","改版","错序","越过另一件事","暂停"] as const)
test("引用链不能穿过 "+why,async()=>{
  const x=await fixture();
  const mid=await x.middle(why==="跨群"?{chatKey:"G2"}:why==="跨账号"?{accountKey:"different"}:why==="引用了他人"?{recipientKey:"other"}:
    why==="未核实本人收件人"?{recipientKey:null}:why==="代发"?{origin:"delegated"}:why==="引用断链"?{replyTo:undefined}:
    why==="错序"?{occurredAt:b.clock.now()+1_000_000}:{});
  if(why==="暂停")x.words.set(mid.f.nativeId,"先别做了");
  if(why==="失权")x.words.delete(mid.f.nativeId);
  if(why==="改版")recordFacts(x.db,[{...mid.f,revision:"2"}]);
  if(why==="越过另一件事")recordFacts(x.db,[mid.f],{matter:{id:"another",goal:"另一件事"}});
  const msg=await x.later(mid.f);
  expect(await x.bind(msg.id)).toContain("没做");
  expect(x.db.get("select analysis from source_events where id=?",msg.id)?.analysis).toBe("pending");
  expect(x.core.chain.context(msg.turn).join("\n")).not.toContain(x.oid);
});

for(const why of ["同名不同人","当前原件撤回","来源失权","目标失权","原信改版","旧会话","旧账号","伪造当前收件人","本人转向别的群"] as const)
test("补充候选不暴露旧任务 "+why,async()=>{
  const x=await fixture();
  const t=await x.say("补充现象",why==="本人转向别的群",
    why==="同名不同人"?{actorKey:"other"}:why==="旧会话"||why==="本人转向别的群"?{chatKey:"other"}:why==="旧账号"?{accountKey:"other",recipientKey:"other"}:{});
  if(why==="当前原件撤回")x.db.run("update source_events set unavailable='deleted' where id=?",t.id);
  if(why==="目标失权")x.words.delete(x.old.f.nativeId);
  if(why==="来源失权")x.words.delete(t.f.nativeId);
  if(why==="原信改版")recordFacts(x.db,[{...x.old.f,revision:"2"}]);
  if(why==="伪造当前收件人")x.db.run("update inbox set sender='sample:someone' where id=?",t.mail.id);
  const view=x.core.chain.context(t.turn).join("\n");
  for(const token of [x.oid,x.matterId,"邀请文案","T1"])expect(view).not.toContain(token);
});

test("原任务暂停时提示未在跟进，不继承旧版本待办或展示主人内部说明",async()=>{
  const x=await fixture();
  x.db.run("update matters set goal='内部预算细节',rev=2,state='paused'");
  const n=await x.say("查一下进度");
  const view=x.core.chain.context(n.turn).join("\n");
  expect(view).toContain('"rev":2');
  expect(view).toContain('"following":false');
  expect(view).not.toContain("T1");
  expect(view).not.toContain("内部预算细节");
});

test("隐藏原请求后即使渠道可读，也不能从未引用的后续消息恢复任务或旧原文",async()=>{
  const x=await fixture();
  x.db.run("insert into hidden_history(kind,entry) values('inbox',?)",x.old.mail.id);
  const later=await x.say("按钮截图");
  const view=x.core.chain.context(later.turn).join("\n");
  expect(view).not.toContain(x.matterId);
  expect(view).not.toContain("邀请按钮");
  expect(await x.bind(later.id)).toContain("没做");
});

test("同批超过十六条原件时保留末尾的真实委托，仍拒绝混入另一来源",async()=>{
  const x=await fixture(), n=await x.say("复现详情");
  const add=(nativeId:string,more:Partial<ChatFact>={})=>{
    x.words.set(nativeId,"复现详情");
    return recordFacts(x.db,[{...n.f,nativeId,text:"复现详情",...more}],{inboxIds:[n.mail.id]})[0];
  };
  for(let i=0;i<17;i++)add("part"+i);
  const id=add("last");
  const view=x.core.chain.context(n.turn).join("\n");
  expect(view).toContain("E"+id);
  expect(view).toContain(x.matterId);
  add("mixed",{accountKey:"another",recipientKey:"another"});
  expect(x.core.chain.context(n.turn).join("\n")).not.toContain(x.matterId);
});
