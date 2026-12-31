import { test, expect, afterEach } from "bun:test";
import { bench, type Bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import type { ChatFact } from "../matters/contracts.ts";
import { recordFacts } from "../matters/store.ts";
import { evidence } from "../matters/sources.ts";

let b:Bench;
afterEach(()=>b?.dispose());

async function scenario() {
  b=await bench();
  const {core}=b,db=core.store,raw=new Map<string,string>();
  core.plug({ id:"paper",actions:[],matterText:(_s,_a,id)=>raw.get(id),matterAudience:()=>"direct" });
  const say=async(text:string,owner=false,extra:Partial<ChatFact>={})=>{
    b.clock.set(b.clock.now()+1000);
    const turn=await b.turn(owner?"feed":"other",text), mail=turn.mails[0];
    const fact:ChatFact={v:1,source:"paper",kind:"chat",accountKey:"org",actorKey:owner?"self":"p",recipientKey:owner?"p":"self",
      direction:owner?"outgoing":"incoming",origin:owner?"owner":"other",text,nativeId:"m"+mail.id,chatKey:"direct",revision:"1",
      occurredAt:b.clock.now(),receivedAt:b.clock.now(),ref:"paper:"+mail.id,...extra};
    raw.set(fact.nativeId,text);
    const [id]=recordFacts(db,[fact],{inboxIds:[mail.id]});
    return {id,fact};
  };
  const run=async(name:string,args:object)=>{
    const out=await buildTools(core).find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (out.content[0] as {text:string}).text;
  };
  const track=(sourceId:number,goal="发布正式环境",extra={})=>run("update_matter",{operation:"track",sourceId,goal,reason:"依据本轮原件",...extra});
  const save=(sourceId:number,title="安排上线")=>run("save_todo",{sourceId,title,want:title,next:"do_now",next_step:"请审批"});
  const code=(id:number,task="发布")=>run("job_code",{task,todo:"T"+id});
  const create=async(text:string,n:number,options={})=>{
    const ask=await say(text);
    expect(await track(ask.id,text,options)).toContain("已记录");
    expect(await save(ask.id,text)).toContain("T"+n);
    expect(await code(n,text)).not.toContain("没做");
    return ask;
  };
  return { core,db,run,say,track,save,code,create };
}

for(const mode of ["待批","执行中","已按住","暂停"] as const)
test("没有引用编号时，同一发布在双方核验后的明确确认只追加依据，保留"+mode,async()=>{
  const x=await scenario();
  await x.create("验收通过的话请上正式",1,{environment:"prod",project:"website"});
  if(mode==="执行中"){ expect(x.core.gate.approve(1)).toBe(true); await b.settle(); }
  if(mode==="已按住" || mode==="暂停") x.db.run("update grants set held=1 where id=1");
  if(mode==="暂停") x.db.run("update matters set state='paused'");
  await x.say("上午测试的那版你看过了么？",true);
  await x.say("等一下我先看看");
  await x.say("确认以后再发布哈",true);
  const ok=await x.say("看了没问题，上正式吧");
  const before=x.db.all("select * from grants"),tasks=x.db.all("select * from jobs");
  const answer=await x.track(ok.id); expect(answer).not.toContain("没做"); expect(answer).toContain("T1");
  expect(await x.save(ok.id)).toContain("T1");
  expect(await x.code(1)).toContain("没做");
  expect(await x.code(1)).toContain("没做");
  expect(x.db.all("select * from grants")).toEqual(before);
  expect(x.db.all("select * from jobs")).toEqual(tasks);
  expect(x.db.all("select state from matters")).toEqual([{state:mode==="暂停"?"paused":"open"}]);
  expect(x.db.all("select progress from matter_obligations")).toEqual([{progress:"pending"}]);
  expect(x.db.all("select * from todos")).toHaveLength(1);
  expect(x.db.all("select * from matter_links where entity_type='request_followup'")).toHaveLength(1);
  expect(await x.track(ok.id)).toContain("T1");
});

test("同一人同一环境有两件，不猜最近一件，明确选中第一项后只追加确认",async()=>{
  const x=await scenario();
  const a=await x.create("分支 alpha 部署到正式",1,{project:"site",environment:"prod"});
  await x.create("分支 beta 部署到正式",2,{project:"site",environment:"prod"});
  const ok=await x.say("看了没问题，上正式吧");
  const reply=await x.track(ok.id);
  expect(reply).toContain("没做"); expect(reply).toContain("T1");expect(reply).toContain("T2");
  expect(await x.save(ok.id)).toContain("没做");
  expect(await x.run("job_code",{task:"再次发布"})).toContain("没做");
  const ob=x.db.get("select id,lower(hex(matter_id)) mid from matter_obligations where request_id=?",a.id)!;
  expect(await x.track(ok.id,"上正式",{matterId:"matter:v1:"+ob.mid,obligationId:ob.id})).toContain("T1");
  expect(await x.save(ok.id)).toContain("T1");
  expect(x.core.gate.open().map(g=>g.id)).toEqual([1,2]);
});

test("仅同一人同一环境无引用、无核验过渡，保留原申请，显式独立可新增",async()=>{
  const x=await scenario();
  await x.create("分支 alpha 部署到正式",1,{environment:"prod"});
  const ok=await x.say("上正式吧");
  expect(await x.track(ok.id)).toContain("没做");
  expect(await x.track(ok.id,"另一件新任务",{independent:true})).toContain("已记录");
  expect(await x.save(ok.id)).toContain("T2");
});

test("同会话新的 DEV 工作分开，随后新正式请求不能吞回第一轮正式",async()=>{
  const x=await scenario();
  await x.create("分支 alpha 部署到 DEV",1,{environment:"dev"});
  await x.create("验收通过了，上正式吧",2,{environment:"prod"});
  await x.create("另一个分支 beta 部署到 DEV",3,{environment:"dev"});
  await x.say("测试环境已更新，你核实一下",true);
  await x.create("没问题，上正式吧",4,{environment:"prod"});
  expect(x.core.gate.open().map(g=>g.id)).toEqual([1,2,3,4]);
});

for(const [next,extra] of [["上正式吧",{project:"mobile"}],["分支 beta 上正式吧",{}],["这版上 DEV 吧",{environment:"dev"}],["版本 bbbbbbb 上正式吧",{}]] as const)
test("指向原件却明确换目标时仍然分别办理 "+next,async()=>{
  const x=await scenario();
  const a=await x.create("分支 alpha 版本 aaaaaaa 发到正式",1,{environment:"prod",project:"site"});
  const ok=await x.say(next,false,{replyTo:evidence(a.fact)});
  expect(await x.track(ok.id,next,extra)).toContain("已记录");
  expect(await x.save(ok.id)).toContain("T2");
});

test("明确引用或同版本能回到原事项，不复用其他人或跨会话的批准",async()=>{
  const x=await scenario();
  const a=await x.create("版本 aaaaaaa 部署到正式",1,{environment:"prod"});
  const ok=await x.say("上正式吧",false,{replyTo:evidence(a.fact)});
  expect(await x.track(ok.id)).toContain("T1");
  const same=await x.say("确认 aaaaaaa 上正式吧");
  expect(await x.track(same.id)).toContain("T1");
  const other=await x.say("上正式吧",false,{actorKey:"someone",chatKey:"else",replyTo:evidence(a.fact)});
  expect(await x.track(other.id)).toContain("已记录");
  expect(await x.save(other.id)).toContain("T2");
});

for(const interrupted of [false,true]) test("没有引用时，先等待补验再明确通过，出现无关事务则暂不复用 "+interrupted,async()=>{
  const x=await scenario();
  await x.create("可以了，麻烦上正式，谢谢",1,{environment:"prod"});
  await x.say("刚才那版你看过了吗？",true);
  await x.say("我只跑了自动化，没有人工看",true);
  await x.say("等一下，上一项忘记了");
  if(interrupted) await x.say("先帮忙做个新的搜索功能");
  await x.say("前面的一起看看再说",true);
  const now=await x.say("看了下没问题 上正式吧 谢谢[拜托]");
  const out=await x.track(now.id);
  if(interrupted) expect(out).toContain("没做");
  else { expect(out).not.toContain("没做"); expect(await x.save(now.id)).toContain("T1"); }
  expect(x.db.all("select state from grants")).toEqual([{state:"card"}]);
  expect(x.db.all("select * from jobs")).toHaveLength(0);
});

for (const wait of ["稍等下，我都忘记昨天那次啦哈哈", "等下 我把前面的给忘了啊", "稍等下，我另外改一个功能"]) {
  test("停下来核验后再确认，不因口语重复申请，也不自动纳入新增要求 " + wait,async()=>{
    const x=await scenario();
    await x.create("验收没问题，帮我发正式",1,{environment:"prod"});
    await x.say("上一版也看过了吗",true);
    await x.say("我跑了自动化，还没看",true);
    await x.say(wait);
    await x.say("上一版一起看看再发布吧",true);
    const ok=await x.say("对过了，没问题，上正式吧");
    const out=await x.track(ok.id);
    if (wait.includes("另外")) expect(out).toContain("没做");
    else {
      expect(out).not.toContain("没做");
      expect(await x.save(ok.id)).toContain("T1");
    }
    expect(x.core.gate.open().map(r=>r.id)).toEqual([1]);
    expect(x.db.all("select * from jobs")).toHaveLength(0);
  });
}

for (const [line,ok] of [["太辛苦了 赵老师[握手]",true],["谢谢你，先撤回",false],["好的，顺便处理另一个",false]] as const)
test("双方核验的间隙可以致谢，但不能吞掉改口 "+line,async()=>{
  const x=await scenario();
  await x.create("帮忙发布到生产环境",1,{environment:"prod"});
  await x.say("昨天的检查了么",true);
  const reply=await x.say("我只查了自动化的结果，没人工看",true);
  await x.say("稍等下 我把昨天的忘了哈哈");
  await x.say(line,false,{replyTo:evidence(reply.fact)});
  await x.say("昨天那次一起看看，前面的用例还报过错",true);
  const again=await x.say("看了下没问题，麻烦上正式，谢谢");
  const out=await x.track(again.id);
  if(ok) { expect(out).toContain("沿用原待办 T1"); expect(await x.save(again.id)).toContain("T1"); }
  else expect(out).toContain("没做");
  expect(x.core.gate.open()).toHaveLength(1);
  expect(x.core.store.all("select * from jobs")).toHaveLength(0);
});
