import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../../exam/bench.ts";
import type { Mail } from "../../inbox.ts";
import { chatPackage } from "../../packages/chat.ts";
import type { Turn } from "../../turn.ts";
import { finishFirstRequests, markFirstRequests, nextFirstMails } from "../commitments/firstRequest.ts";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";

type Link = NonNullable<Parameters<typeof chatPackage>[0]["link"]>;
type Hooks = Parameters<Link["listen"]>[0];
let b: Bench;
afterEach(() => b?.dispose());

async function setup(type:"direct"|"group"="direct", plugin="dingtalk") {
  b=await bench();
  const {core}=b, db=core.store;
  let hooks!:Hooks, flush!:(chat?:string)=>void;
  const link={source:{catch_up:"history"},listen(h:Hooks){hooks=h; h.up("org:verified");return ()=>{};}} as unknown as Link;
  core.plug(chatPackage({plugin,name:"工作",clock:b.clock,work:b.dir,dir:b.dir,home:b.dir,link,
    onFlush:f=>flush=f,quiet:[3600000,3600000],catchUpAfter:3600000,settings:{on:true,set:{}}}));
  let sequence=0;
  function say(sender:string,text:string,hints:SourceEventLine["hints"]={},time?:number) {
    const id="message"+(++sequence);
    hooks.event({type:"event",id,chat:{key:"room",type,label:"同名会话"},sender:{key:sender,name:"同名"},
      occurred_at:new Date(b.clock.now()+(time??sequence)*1000).toISOString(),text,is_self:sender==="mine",truncated:false,
      reply_target:type==="direct" ? {chat:"direct",conversationId:"room",openDingtalkId:"p"} : null,
      thread_key:"",url:null,hints:{mentions_self:sender!=="mine",...hints}},"org:verified");
    return id;
  }
  const source=(id:string)=>db.get("select id from source_events where native_id=?",id)!.id as number;
  const mail=(sender:string)=>db.get<Mail>("select * from inbox where sender=?",plugin+":"+sender)!;
  const ids=(m:Mail)=>db.all("select s.native_id id from source_inbox i join source_events s on s.id=i.source_id where i.inbox_id=? order by s.id",m.id).map(r=>r.id);
  function silent(m:Mail,requests:string[]) {
    db.run("update inbox set route='wake' where id=?",m.id);m.route="wake";
    markFirstRequests(core,m,requests.map(source));
    core.inbox.take([m.id]);core.inbox.read([m.id]);core.inbox.done([m.id]);
    finishFirstRequests(core,{id:core.journal.newTurn("测试"),from:"other",mails:[m]} as Turn);
    return nextFirstMails(core).find(x=>x.id===m.id);
  }
  return {core,db,say,source,mail,ids,flush:()=>flush(),silent};
}

test("同群同名两人只带各自的有效本人答复，无收件人的本人承诺单独提交一次",async()=>{
  const x=await setup("group");
  const a=x.say("p","把甲发到测试"),z=x.say("q","把乙发到正式");
  const answer=x.say("mine","已给甲发测试版",{quoted_message_id:a});
  const promised=x.say("mine","我明天对一下表");
  const forQ=x.say("mine","乙要哪个版本",{mention_keys:["q"]});
  x.flush();
  expect(x.ids(x.mail("p"))).toEqual([a,answer]);
  expect(x.ids(x.mail("q"))).toEqual([z,forQ]);
  expect(x.mail("p").note).not.toMatch(/明天|乙/);
  expect(x.mail("q").note).not.toMatch(/明天|甲/);
  const feed=x.db.all<Mail>("select * from inbox where who='feed'");
  expect(feed).toHaveLength(1);
  expect(x.ids(feed[0])).toEqual([promised]);
  expect(feed[0].body).toContain("明天");
  x.flush();
  expect(x.db.all("select id from inbox")).toHaveLength(3);
});

test("收件人与引用冲突、引用已撤回或群发给多个人，不塞给任一外部发件人",async()=>{
  const x=await setup("group");
  const a=x.say("p","给我最新方案"),z=x.say("q","查一下蓝色版本");
  const conflict=x.say("mine","另有意见",{quoted_message_id:a,mention_keys:["q"]});
  const many=x.say("mine","我明天发",{mention_keys:["p","q"]});
  const gone=x.say("mine","发好了",{quoted_message_id:z});
  // 排队期间发生撤回，两端都能核实原件失效。
  const db=new Database(b.dir+"/dingtalk.db");
  db.query("update matter_sources set unavailable='deleted' where native=?").run(z);
  db.close();
  x.db.run("update source_events set unavailable='deleted' where native_id=?",z);
  x.flush();
  expect(x.ids(x.mail("p"))).toEqual([a]);
  expect(x.ids(x.mail("q"))).not.toContain(gone);
  expect(x.ids(x.db.get<Mail>("select * from inbox where who='feed'")!)).toEqual([conflict,many,gone]);
});

test("按真实先后标明谁说了什么，同秒不凭入库顺序认定本人已答",async()=>{
  const x=await setup();
  x.say("mine","我去找另一份材料",{},1);
  x.say("p","帮我加一个开发任务",{},2);
  x.say("mine","收到",{},2);
  x.say("p","再补充验收范围",{},3);
  x.flush();
  const note=x.mail("p").note!;
  expect(note).not.toContain("已经回了");
  expect(note).toContain("在本批来信前");
  expect(note).toContain("同一时刻");
  expect(note).toContain("逐项");
});

test("只答复甲，不替代更早提出的乙。收到或追问也不能算甲已落地",async()=>{
  const x=await setup();
  const a=x.say("p","查一下甲的版本");
  const z=x.say("p","同时查一下乙");
  x.say("mine","收到，甲要对比哪个版本？",{quoted_message_id:a});
  x.flush();
  const m=x.mail("p");
  expect(m.note).toContain("引用第1条");
  expect(m.note).not.toContain("已经回了");
  const retry=x.silent(m,[a,z]);
  expect(retry?.note).toContain("E"+x.source(a));
  expect(retry?.note).toContain("E"+x.source(z));
});

for(const origin of ["未点名","给别人","仅代发"] as const)
  test("群中"+origin+"不应消灭明确委托的补查资格",async()=>{
    const x=await setup("group");
    const a=x.say("p","请给网站加个按钮");
    x.say("mine","先查一下",{...(origin==="给别人"?{mention_keys:["q"]}:origin==="仅代发"?{delegated:true,mention_keys:["p"]}:{})});
    x.flush();
    expect(x.silent(x.mail("p"),[a])?.note).toContain("E"+x.source(a));
  });

test("同批对方追加资料，本人只回复收到，未创建任务的首封仍补看且不发起任何外部动作",async()=>{
  const x=await setup();
  const a=x.say("p","开发任务请登记");
  x.say("p","附件是设计");
  x.say("mine","收到");
  x.flush();
  expect(x.silent(x.mail("p"),[a])?.note).toContain("E"+x.source(a));
  expect(x.core.gate.open()).toHaveLength(0);
  expect(b.world.effects()).toHaveLength(0);
});

test("飞书私聊只翻看过的历史本人发言不能冒充实时答复",async()=>{
  const x=await setup("direct","feishu-user");
  x.say("p","请安排开发",{},10);
  const db=new Database(b.dir+"/feishu-user.db");
  try{
    db.query("insert into messages(chat,source,sender,name,mine,body,at,files,call,given) values(1,'old','mine','',1,'旧历史',?,'[]',0,2)").run(b.clock.now()+30_000);
    x.flush();
    expect(x.mail("p").note??"").not.toContain("旧历史");
  }finally{db.close();}
});
