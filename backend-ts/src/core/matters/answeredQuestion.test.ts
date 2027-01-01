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
  if(mode==="看板")x.db.run("update journal set status=json_set(status,'$.issue',json('{}')) where text='owner-question:1:1'");
  if(mode==="已有授权")x.db.insert("grants",{kind:"once",action:"job_code",print:"x",state:"card",todo:1,created_at:1,updated_at:1});
  if(mode==="已有工作")x.db.insert("jobs",{kind:"code",task:"旧任务",todo:1,state:"running",by_owner:0,started_at:1});
  if(mode==="后续撤销")await x.say("先不开会了");
  expect(()=>retireAnsweredQuestion(x.core,r.t,args)).toThrow();
  expect(x.current().next_kind).toBe("ask_owner");
  expect(x.db.all("select * from inbox where who='owner'")).toHaveLength(0);
});
