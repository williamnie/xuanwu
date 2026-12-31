import {expect, test} from "bun:test";
import { Database } from "bun:sqlite";
import type { Host } from "../../package.ts";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { chatRelay } from "./relay.ts";

function sample() {
  const db = new Database(":memory:");
  db.run(`create table chats(id integer primary key,key text,type text);
    insert into chats values(1,'room','group'),(2,'second','group'),(3,'peer','direct');
    create table messages(id integer primary key,sender text,name text,body text,chat int,mine int,source text,at int,call int)`);
  const relay = chatRelay(db, "sample", () => "me", () => true);
  relay.connect({chatEvent:()=>false} as unknown as Host);
  const tell = (id:string,mine=0,call=0,parent?:string,channel=1,hints={}) => {
    const chat={id:channel,key:["","room","second","peer"][channel],type:channel===3?"direct" as const:"group" as const};
    const sender=mine ? "self" : "peer";
    const line:SourceEventLine = { id, type:"event", chat:{ key:chat.key,type:chat.type,label:chat.key }, is_self:!!mine, sender:{ key:sender,name:"同名" },
      occurred_at:"2027-01-01T01:01:01Z",text:"请登记开发",truncated:false,thread_key:"",reply_target:null,
      hints:parent ? {quoted_message_id:parent,...hints}:hints,url:null };
    relay.record(line,chat,1,()=>{
      db.query("insert into messages(sender,name,body,chat,mine,source,at,call) values(?,?,?,?,?,?,?,?)")
        .run(sender,"同名",line.text,channel,mine,id,1,call);
    });
  };
  return { tell, db, audience:(id:string)=>relay.audience("sample","me",id) };
}

test("关注群的每条消息仍能分拣，但只有点名和直接找本人的引用才算定向委托",()=>{
  const {db,tell,audience}=sample();
  try {
    tell("watch",0,2); tell("mention",0,1); tell("peer",0,0,undefined,3);
    expect(audience("mention")).toBe("addressed");
    expect(audience("peer")).toBe("direct");
    expect(audience("watch")).toBe("group");
  } finally { db.close(); }
});

test("未点名群里引用他人或代发不提升为直接找主人，引用本人须同账号同群并且原件仍有效",()=>{
  const {db,tell,audience}=sample();
  try {
    tell("mine",1); tell("delegated",2); tell("someone");
    tell("otherReply",0,0,"someone"); tell("dwsReply",0,0,"delegated");
    tell("ownReply",0,0,"mine"); tell("across",0,0,"mine",2);
    expect(audience("ownReply")).toBe("addressed");
    expect(audience("across")).toBe("group");
    expect(audience("otherReply")).toBe("group");
    expect(audience("dwsReply")).toBe("group");
  } finally { db.close(); }
});

for (const [field,value] of [["revision","2"],["unavailable","deleted"],["account","another"]] as const)
test("群里引用的原件后来变化，再判断不能继续冒充本人 "+field,()=>{
  const {db,tell,audience}=sample();
  try {
    tell("mine",1); tell("reply",0,0,"mine");
    expect(audience("reply")).toBe("addressed");
    db.query("update matter_sources set "+field+"=? where native='mine'").run(value);
    expect(audience("reply")).toBe("group");
  } finally { db.close(); }
});

test("关注群多路订阅乱序只提升真实点名，不重投旧信，不把后来开启分拣当成点名",async()=>{
  const {bench}=await import("../../exam/bench.ts");
  const {chatPackage}=await import("../../packages/chat.ts");
  const {join}=await import("node:path");
  const b=await bench();
  type Link=NonNullable<Parameters<typeof chatPackage>[0]["link"]>;
  type Hooks=Parameters<Link["listen"]>[0];
  let hooks!:Hooks, flush!:(key?:string)=>void;
  const link={source:{catch_up:"history"},listen(h:Hooks){hooks=h;h.up("account");return ()=>{};}} as unknown as Link;
  const pack=chatPackage({plugin:"dingtalk", name:"钉钉",dir:b.dir,work:b.dir,home:b.dir,clock:b.clock,settings:{on:true,set:{}},
    link,onFlush:f=>flush=f,quiet:[3600000,3600000],catchUpAfter:3600000});
  const db=new Database(join(b.dir,"dingtalk.db"));
  const audience=(id:string)=>pack.matterAudience!("dingtalk","account",id);
  try {
    b.core.plug(pack);
    const emit=(id:string,yes=false,sender="peer")=>hooks.event({type:"event",id,chat:{key:"room",type:"group",label:"讨论组"},sender:{key:sender,name:"同名"},
      occurred_at:new Date(b.clock.now()).toISOString(),text:"查文档",is_self:false,truncated:false,thread_key:"",reply_target:null,hints:{mentions_self:yes},url:null},"account");
    emit("later");
    db.run("insert into tiers values ('chat','room','triage')");
    emit("later"); flush();
    expect(audience("later")).toBe("group");
    emit("early");
    emit("early",true,"other");
    expect(audience("early")).toBe("group");
    emit("early",true); flush();
    expect(audience("early")).toBe("addressed");
    emit("late");flush();
    expect(audience("late")).toBe("group");
    const count=()=>b.core.store.all("select id from inbox where who='other'").length;
    expect(count()).toBe(3);
    emit("late",true);emit("late",true);flush();
    expect(audience("late")).toBe("addressed");
    expect(count()).toBe(3);
  } finally {db.close();b.dispose();}
});

test("引用本人发言但明确喊另一个群友或全员，不变成本人的新委托",()=>{
  const {db,tell,audience}=sample();
  try {
    tell("mine",1);
    tell("another",0,2,"mine",1,{mention_keys:["other"]});
    tell("everyone",0,2,"mine",1,{at_all:true});
    expect(audience("another")).toBe("group");
    expect(audience("everyone")).toBe("group");
    expect(db.query("select reply from matter_sources where native='another'").get()).toBeTruthy();
  } finally { db.close(); }
});

test("旧库缺少点名对象，仅凭引用不能补出定向委托，明确点名照旧有效",()=>{
  const {db,tell}=sample();
  try {
    tell("mine",1); tell("reply",0,2,"mine"); tell("mention",0,1);
    db.run("alter table matter_sources drop column indirect");
    const migrated=chatRelay(db,"sample",()=>"me",()=>true);
    expect(migrated.audience("sample","me","mention")).toBe("addressed");
    expect(migrated.audience("sample","me","reply")).toBe("group");
    expect(migrated.text("sample","me","reply")).toBe("请登记开发");
  } finally { db.close(); }
});
