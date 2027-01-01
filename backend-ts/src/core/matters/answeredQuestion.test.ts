import {afterEach, expect, test} from "bun:test";
import {bench, type Bench} from "../exam/bench.ts";
import {buildTools} from "../tools.ts";
import type {ChatFact} from "./contracts.ts";
import {recordFacts} from "./store.ts";
import {evidence} from "./sources.ts";
import {answeredQuestionHints,retireAnsweredQuestion} from "./answeredQuestion.ts";

let b:Bench;
afterEach(()=>b?.dispose());

const question = {text:"对方想确认沟通顺序，现在先开会，还是继续修问题？",choices:["现在开会","先修问题"],about:"沟通顺序"};
async function fixture(options=question,request="现在开个会，还是先把问题修完？") {
  b=await bench();
  const {core}=b,db=core.store,words=new Map<string,string>();
  let group=false;
  const pack={id:"sample",actions:[],matterText:(_s:string,_a:string,id:string)=>words.get(id),matterAudience:()=>"direct" as const};
  const plugin={...pack,matterAudience:()=>group?"group" as const:"direct" as const};
  core.plug(plugin); b.swap({packages:[plugin]});
  const say=async(text:string,owner=true,extra:Partial<ChatFact>={})=>{
    b.clock.set(b.clock.now()+1000);
    const t=await b.turn(owner?"feed":"other",text);
    const m=t.mails[0];if(!owner){db.run("update inbox set sender='sample:p' where id=?",m.id);m.sender="sample:p";}
    const f:ChatFact={v:1,kind:"chat",source:"sample",accountKey:"org",chatKey:"dm",nativeId:"c"+m.id,
      revision:"1",ref:"c"+m.id,actorKey:owner?"self":"p",recipientKey:owner?"p":"org",
      origin:owner?"owner":"other",direction:owner?"outgoing":"incoming",occurredAt:b.clock.now(),receivedAt:b.clock.now(),text,...extra};
    words.set(f.nativeId,text);
    const [id]=recordFacts(db,[f],{inboxIds:[m.id]});
    return {t,id,f};
  };
  const use=async(name:string,args:object)=>{
    const v=await buildTools(core).find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (v.content[0]as{text:string}).text;
  };
  const req=await say(request,false);
  expect(await use("update_matter",{operation:"track",sourceId:req.id,goal:options.about,reason:"需要主人决定"})).toContain("已记录");
  expect(await use("ask_owner",{...options,sourceId:req.id})).not.toContain("没做");
  const row=db.get("select lower(hex(matter_id)) as mid,id from matter_obligations")!;
  const args=(sourceId:number)=>({sourceId,matterId:"matter:v1:"+row.mid,rev:1,obligationId:String(row.id),
    answeredQuestion:{todo:1,questionRev:1,requestId:req.id}});
  const current=()=>db.get("select * from todos where id=1")!;
  return {core,db,req,use,say,args,current,words,group:()=>{group=true;}};
}

for(const mode of ["明确表达","直接引用","明确准备后回应"] as const)
test("普通私聊选择由模型按原件核对，仅收起该问题 "+mode,async()=>{
  const x=await fixture();
  if(mode==="明确准备后回应")await x.say("我先准备一下设备");
  const reply=await x.say(mode==="明确表达"?"现在先开会吧":"可以，来吧",true,mode==="直接引用"?{replyTo:evidence(x.req.f)}:{});
  const before=x.db.all("select id,state,rev from matters");
  const opts=x.args(reply.id);
  expect(answeredQuestionHints(x.core,reply.t).join("")).toContain("answeredQuestion");
  expect(x.current().next_kind).toBe("ask_owner");
  retireAnsweredQuestion(x.core,reply.t,opts);
  expect(x.current()).toMatchObject({state:"open",by_owner:0,next_kind:"wait_for",question_choices:"[]",question_rev:2});
  expect(x.db.all("select id,state,rev from matters")).toEqual(before);
  expect(x.db.get("select progress from matter_obligations")?.progress).toBe("pending");
  expect(x.db.all("select id from inbox where who='owner' or key like 'answer/%'")).toHaveLength(0);
  expect(x.db.all("select id from grants union all select id from jobs")).toHaveLength(0);
  expect(()=>retireAnsweredQuestion(x.core,reply.t,opts)).toThrow();
  expect(x.db.all("select * from journal where kind='mark' and text='external-answer:T1:1'")).toHaveLength(1);
});

for(const text of ["收到","ok","我一会看看","好，来吧","我准备一下设备","可以","还有哪些人开会？","好，你去推生产吧","晚点吧","先开会，顺便把权限给他","先修好了再说"])
test("短应答、问详情或授权语义不消除问卡 "+text,async()=>{
  const x=await fixture();
  const r=await x.say(text);
  expect(answeredQuestionHints(x.core,r.t)).toEqual([]);
  expect(()=>retireAnsweredQuestion(x.core,r.t,x.args(r.id))).toThrow();
  expect(x.current().next_kind).toBe("ask_owner");
});

for (const target of ["登录授权","付款","充值","管理员","上正式","发生产","更新测试环境","上线","推送","部署","密码","买入","批准","账号","删库","合并分支","签合同","邀请账户"])
test("即使含沟通字样也不能核销涉及实际操作的决定 "+target,async()=>{
  const x=await fixture({...question,choices:["先开会",target],about:target+"核对"},"先开会还是"+target+"？");
  const r=await x.say("现在先开会吧");
  expect(answeredQuestionHints(x.core,r.t)).toEqual([]);
  expect(()=>retireAnsweredQuestion(x.core,r.t,x.args(r.id))).toThrow();
  expect(x.current().next_kind).toBe("ask_owner");
});

for(const mode of ["同名他人","同人他群","账号变化","群聊","代发","旧回复","同秒","撤回","改了题","缺原件","其它引用","不在本轮","错误责任","过期问题","看板","已有授权","已有工作","插入新要求","多人决定","后续撤销"]as const)
test("归属和范围有变化时保留原问题 "+mode,async()=>{
  const x=await fixture();
  if(mode==="多人决定")await x.use("ask_owner",{...question,sourceId:x.req.id,text:"要不要现在语音沟通？",about:"另一项沟通"});
  if(mode==="插入新要求")await x.say("支付问题看一下",false);
  const r=await x.say("现在先开会吧",true,
    mode==="同名他人"?{recipientKey:"q"}:mode==="同人他群"?{chatKey:"dm2"}:mode==="账号变化"?{accountKey:"org2"}:
    mode==="代发"?{origin:"delegated"}:mode==="旧回复"?{occurredAt:x.req.f.occurredAt-1}:
    mode==="同秒"?{occurredAt:x.req.f.occurredAt}:mode==="其它引用"?{replyTo:{...evidence(x.req.f),nativeId:"wrong"}}:{});
  const args=x.args(r.id);
  if(mode==="群聊")x.group();
  if(mode==="撤回")x.db.run("update source_events set unavailable='deleted' where id=?",x.req.id);
  if(mode==="改了题")x.db.run("update todos set next_text='改成正式上线吗' where id=1");
  if(mode==="缺原件")x.words.delete(r.f.nativeId);
  if(mode==="不在本轮")args.sourceId=313;
  if(mode==="错误责任")args.obligationId="foreign";
  if(mode==="过期问题")args.answeredQuestion.questionRev++;
  if(mode==="看板")x.core.journal.add("mark",{text:"owner-question:1:1",status:JSON.stringify({issue:{id:7}})});
  if(mode==="已有授权")x.db.insert("grants",{kind:"once",action:"job_code",print:"x",state:"card",todo:1,created_at:1,updated_at:1});
  if(mode==="已有工作")x.db.insert("jobs",{kind:"code",task:"旧任务",todo:1,state:"running",by_owner:0,started_at:1});
  if(mode==="后续撤销")await x.say("先不开会了");
  expect(()=>retireAnsweredQuestion(x.core,r.t,args)).toThrow();
  expect(x.current().next_kind).toBe("ask_owner");
  expect(x.db.all("select * from inbox where who='owner'")).toHaveLength(0);
});

test("工具入口在本人有明确答复时只收起沟通问题，原故障和别单审批不变",async()=>{
  const {viewText}=await import("../view.ts");
  const x=await fixture();
  const other=x.db.insert("todos",{title:"追查停滞",want:"排查原请求的异常",by_owner:0,by_name:"甲",next_kind:"wait_for",
    state:"open",next_text:"核对进度",created_at:b.clock.now(),updated_at:b.clock.now()});
  x.db.insert("grants",{kind:"once",action:"job_code",print:"other",args:"{}",state:"card",todo:other,created_at:b.clock.now(),updated_at:b.clock.now()});
  const grants=x.db.all("select * from grants"),another=x.db.get("select * from todos where id=?",other);
  const first=await x.say("我先准备一下设备");
  expect(viewText(x.core,first.t)).not.toContain("answeredQuestion");
  const reply=await x.say("可以，来吧");
  expect(viewText(x.core,reply.t)).toContain("answeredQuestion");
  const before=x.db.all("select * from inbox where who='owner'");
  const payload={operation:"respond",...x.args(reply.id),reason:"已在原会话约好先沟通"};
  const result=await x.use("update_matter",payload);
  expect(result).not.toContain("没做");
  expect(x.current().state).toBe("open");
  expect(x.current().next_kind).toBe("wait_for");
  expect(x.db.get("select progress from matter_obligations")?.progress).toBe("responded");
  expect(x.db.get("select * from todos where id=?",other)).toEqual(another);
  expect(x.db.all("select * from grants")).toEqual(grants);
  expect(x.db.all("select * from inbox where who='owner'")).toEqual(before);
  expect(x.db.all("select id from jobs")).toHaveLength(0);
  expect(viewText(x.core,reply.t)).not.toContain("answeredQuestion");
  expect(await x.use("update_matter",payload)).toContain("没做");
  expect(x.db.all("select * from journal where kind='mark' and text='external-answer:T1:1'")).toHaveLength(1);
});

test("工具入口拒绝 notify、无版本、错目标、错责任、错原信和伪造原件，拒绝后不留半条决定",async()=>{
  const x=await fixture(),r=await x.say("我们现在先开会吧");
  const args={operation:"respond",...x.args(r.id),reason:"仅核对这次沟通"};
  const before=x.current(),old=x.db.all("select * from matter_obligations");
  for(const patch of [
    {operation:"notify"},{operation:"track"},{rev:undefined},{rev:9},{sourceId:x.req.id},
    {matterId:"matter:v1:"+"7".repeat(64)},{obligationId:"old"},
    {answeredQuestion:{...args.answeredQuestion,todo:1234}},
    {answeredQuestion:{...args.answeredQuestion,requestId:r.id}},
    {answeredQuestion:{...args.answeredQuestion,questionRev:2}},
  ]){
    expect(await x.use("update_matter",{...args,...patch})).toContain("没做");
    expect(x.current()).toEqual(before);
    expect(x.db.all("select * from matter_obligations")).toEqual(old);
  }
  expect(x.db.all("select * from journal where kind='mark' and text='external-answer:T1:1'")).toHaveLength(0);
  expect(x.db.all("select id from grants union all select id from jobs union all select id from inbox where who='owner'")).toHaveLength(0);
});

test("独立的文字和语音选择也能核实，不局限于某一种会话",async()=>{
  const x=await fixture({text:"这件事语音还是文字沟通？",choices:["现在语音","文字说明"],about:"沟通方式"},"这件事用语音还是文字说？");
  const r=await x.say("文字说明就好");
  expect(answeredQuestionHints(x.core,r.t)).toHaveLength(2);
  expect(await x.use("update_matter",{operation:"respond",...x.args(r.id),reason:"只核对本人已经选择的交流方式"})).not.toContain("没做");
  expect(x.current()).toMatchObject({state:"open",next_kind:"wait_for",by_owner:0});
  expect(x.db.all("select id from grants union all select id from inbox where who='owner'")).toHaveLength(0);
});

for(const target of ["收款二维码","银行转账","提现金额","验证码","开通准入","积分扣减","签名","密保口令","代发私信","预算额度"])
test("沟通名义不能替代真正的敏感审批 "+target,async()=>{
  const x=await fixture({...question,about:"沟通方式"},target+"怎么处理？先开会还是晚点？");
  const r=await x.say("先开会吧");
  expect(answeredQuestionHints(x.core,r.t)).toEqual([]);
  expect(await x.use("update_matter",{operation:"respond",...x.args(r.id),reason:"没有得到正式许可"})).toContain("没做");
  expect(x.current().next_kind).toBe("ask_owner");
});

for (const choices of [["先修上次的问题，晚一点再讲解","现在先听同事宣讲新流程，之后再修问题"],["先讲解一下新功能，再修 bug","先修 bug，修完再做介绍"]])
test("讲解先后顺序可由主人在原单聊表态，插入的故障现象仍独立保留 "+choices[0],async()=>{
  const x=await fixture({text:"同事想给你介绍新流程，要先修问题，还是先听他讲？",choices,about:"沟通顺序"},
    "现在给你讲一下新功能，还是你先修一下前面的问题？");
  await x.say("我找一下设备");
  const symptom=await x.say("昨天这个位置就一直卡住，今天还是原样",false);
  const before=x.db.get("select * from source_events where id=?",symptom.id);
  const r=await x.say("可以了，来吧");
  expect(answeredQuestionHints(x.core,r.t)).toHaveLength(2);
  expect(await x.use("update_matter",{...x.args(r.id),operation:"respond",reason:"已明确选择先听讲解"})).not.toContain("没做");
  expect(x.db.get("select * from source_events where id=?",symptom.id)).toEqual(before);
  expect(x.db.all("select * from grants")).toHaveLength(0);
  expect(x.current().state).toBe("open");
  expect(x.current().next_kind).toBe("wait_for");
});

for (const line of ["还是卡住了，帮我再发一版","还是卡住，先别讲了","不要开会，先把问题处理了","还是有问题，需要付款","能先给我修一下吗？"])
test("补充中有真正的新要求不能当作会前闲聊 "+line,async()=>{
  const x=await fixture();
  await x.say("我先准备一下");
  await x.say(line,false);
  const answer=await x.say("好，来吧");
  expect(answeredQuestionHints(x.core,answer.t)).toHaveLength(0);
  expect(await x.use("update_matter",{operation:"respond",...x.args(answer.id),reason:"无法确认"})).toContain("没做");
  expect(x.current().next_kind).toBe("ask_owner");
});

for(const [extra,canClose] of [["今天再看仍是同一个结果",true],["明天别开会了",false],["顺便处理另一个故障",false]] as const)
test("约定沟通被旧话题引用和分条故障描述打断 "+extra,async()=>{
  const x=await fixture({text:"先讲解新方案，还是先修问题？",choices:["先改 bug，稍后再讨论","先讲解方案，讲完再修问题"],about:"沟通次序"});
  const earlier=await x.say("还出现提示吗？");
  x.db.run("update source_events set occurred_at=? where id=?",x.req.f.occurredAt-100,earlier.id);
  await x.say("没有",false,{replyTo:evidence(earlier.f)});
  await x.say("行，等我找个设备");
  await x.say("上次开始一直没有进展",false);
  await x.say(extra,false);
  const answer=await x.say("OK，开始吧");
  const hints=answeredQuestionHints(x.core,answer.t);
  expect(hints.length>0).toBe(canClose);
  expect(x.current().next_kind).toBe("ask_owner");
  expect(x.db.all("select id from grants")).toEqual([]);
});
