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
  relay.connect({chatEvent:()=>false} as Host);
  const tell = (id:string,mine=0,call=0,parent?:string,channel=1) => {
    const chat={id:channel,key:["","room","second","peer"][channel],type:channel===3?"direct" as const:"group" as const};
    const sender=mine ? "self" : "peer";
    const line:SourceEventLine = { id, type:"event", chat:{ key:chat.key,type:chat.type,label:chat.key }, is_self:!!mine, sender:{ key:sender,name:"同名" },
      occurred_at:"2027-01-01T01:01:01Z",text:"请登记开发",truncated:false,thread_key:"",reply_target:null,
      hints:parent ? {quoted_message_id:parent}:{},url:null };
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
