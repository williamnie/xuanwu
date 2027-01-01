import {afterEach,expect,test} from "bun:test";
import {bench,type Bench} from "./bench.ts";
import {buildTools} from "../tools.ts";
import {recordFacts} from "../matters/store.ts";
import type {ChatFact} from "../matters/contracts.ts";
import {subjectsOf} from "../subjects.ts";
let b:Bench;
afterEach(()=>b?.dispose());

async function sample(multiple=false) {
  b=await bench();
  const {core}=b,store=core.store;
  const turn=await b.turn("other","甲页面不能刷新。乙详情没有图。"),mail=turn.mails[0];
  const t=(nativeId:string):ChatFact=>({v:1,source:"inbox",accountKey:"local",nativeId,revision:"1",kind:"chat",
    origin:"other",actorKey:mail.sender!,recipientKey:"local",direction:"incoming",chatKey:mail.channel,
    occurredAt:b.clock.now(),receivedAt:b.clock.now(),ref:"inbox:"+nativeId,text:mail.body,
    segments:mail.body.split("。").filter(Boolean).map((text,i)=>({id:String(i+1),text}))});
  const [a,z]=recordFacts(store,multiple?[t("a"),t("b")]:[t("a")],{inboxIds:[mail.id]});
  const use=async(name:string,args:object)=>{
    const action=buildTools(b.core).find(t=>t.name===name)!;
    const output=await action.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (output.content[0] as {text:string}).text;
  };
  for(const [sourceId,segmentId,goal]of [[a,"1","甲页刷新"],[z??a,"2","乙页图片"]] as const)
    expect(await use("update_matter",{operation:"track",reason:"核实反馈",sourceId,segmentId,goal})).toContain("已记录");
  const rows=()=>b.core.store.all("select id,next_text,question_choices from todos where state='open' and next_kind='ask_owner' order by id");
  const told=()=>b.core.store.all("select text from conversation where how='proactive'");
  return {a,z,core,store,turn,use,rows,told};
}
const choices=["先修","先核实"];
const q={text:"甲页面先怎么处理？",about:"页面反馈",choices};
const old={title:q.about,want:"核实处理方式",next:"ask_owner",next_step:q.text,choices};

test("双项原件：旧入口不能自己留一张问卡；明确告知主脑，正式提问只有一张",async()=>{
  const x=await sample();
  const answer=await x.use("save_todo",{...old,sourceId:x.a});
  expect(answer).toContain("没做");
  expect(answer).toContain("ask_owner");
  expect(x.rows()).toHaveLength(0);
  expect(x.told()).toHaveLength(0);
  expect(await x.use("tell_owner",{...q,reply:"choose"})).not.toContain("没做");
  expect(await x.use("ask_owner",{...q,text:"甲页面先怎么处理?",choices:[...choices].reverse()})).toContain("已经问过");
  expect(x.rows()).toHaveLength(1);
  expect(x.told()).toEqual([{text:q.text}]);
  expect(subjectsOf(x.core).counts.waiting).toBe(1);
  expect(await x.use("save_todo",{...old,sourceId:x.a})).toContain("ask_owner");
  expect(x.rows()).toHaveLength(1);
});

test("同一条原件两件事，主题相同、按钮相同也应保留两道不同的问题",async()=>{
  const x=await sample(),other={...q,text:"乙页图片先怎么处理？"};
  await x.use("ask_owner",q);
  await x.use("tell_owner",{...other,reply:"choose"});
  await x.use("tell_owner",{...q,reply:"choose",choices:[...choices].reverse()});
  expect(x.rows().map(r=>r.next_text)).toEqual([q.text,other.text]);
  expect(x.told()).toEqual([{text:q.text},{text:other.text}]);
  expect(x.core.gate.open()).toHaveLength(0);
});

test("两条原件恰好需要问同一问题，分别绑定各自原件，不能用一个答案覆盖另一项",async()=>{
  const x=await sample(true);
  for (const sourceId of [x.a,x.z])
    expect(await x.use("ask_owner",{...q,sourceId})).not.toContain("没做");
  expect(await x.use("tell_owner",{...q,reply:"choose",sourceId:x.a})).toContain("已经问过");
  expect(x.rows()).toHaveLength(2);
  expect(x.told()).toHaveLength(2);
  expect(x.store.all(`select distinct cast(l.entity_id as integer) task,e.source_id from matter_links l
    join matter_events e on e.matter_id=l.matter_id where l.entity_type='todo' and l.role='owner' order by task`))
    .toEqual([{task:1,source_id:x.a},{task:2,source_id:x.z}]);
  expect(await x.use("ask_owner",{...q,text:"另一个问题",sourceId:12345})).toContain("没做");
  expect(x.rows()).toHaveLength(2);
});

test("普通外部进展仍能保存，旧入口不能用 id 改写已经绑定的外部问题",async()=>{
  const x=await sample();
  expect(await x.use("save_todo",{title:"查证",want:"核对情况",next:"do_now",next_step:"看报错",sourceId:x.a})).toContain("T1");
  expect(await x.use("save_todo",{id:"T1",...old})).toContain("ask_owner");
  expect(x.store.get("select next_kind from todos where id=1")?.next_kind).toBe("do_now");
  await x.use("ask_owner",q);
  const t=x.rows()[0];
  expect(await x.use("save_todo",{id:"T"+t.id,next_step:"改成推生产？"})).toContain("没做");
  expect(x.rows()).toEqual([t]);
  expect(await x.use("save_todo",{id:"T"+t.id,known:"已查到日志"})).not.toContain("没做");
  expect(x.rows()).toEqual([t]);
});
