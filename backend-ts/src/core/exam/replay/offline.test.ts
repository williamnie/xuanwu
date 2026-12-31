import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const me = "private-account-user";
const raw = (n:number,time:string,extra={}) => ({
  messageId:"private-message-"+n, senderOpenDingTalkId:"private-account-peer", sender:"private-person",
  createTime:"2026-12-31 "+time,senderType:"user",text:"private-content-"+n,...extra,
});
function example(){
  const dm=[raw(1,"10:00:00"),raw(2,"10:01:00"),raw(3,"10:03:00"),raw(5,"10:04:00")];
  const group=raw(4,"10:02:00",{atOpenDingTalkIds:[me]});
  return {
    all:{ paging:{total:5,complete:true,sourceExhausted:true,truncated:false,hasMore:false},result:{
      conversationMessagesList:[{openConversationId:"private-dm",singleChat:true,messages:dm},
        {openConversationId:"private-group",singleChat:false,messages:[group]}] } },
    at:{complete:true,failedCount:0,items:[group]},
  };
}
const labels=[
  {i:1,to:"wake",work:true,actions:[{kind:"work",topic:"private-title"}]},
  {i:2,to:"wake",work:true,actions:[{kind:"check",topic:"private-check"}]},
  {i:3,to:"keep"},
];
let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"private-replay-")); install(example());});
afterEach(()=>rmSync(dir,{force:true,recursive:true}));
const file=(name:string)=>join(dir,name+".json");
function install(f:ReturnType<typeof example>){
  writeFileSync(file("all"),JSON.stringify(f.all));
  writeFileSync(file("at"),JSON.stringify(f.at));
}
function run(command:string,mustFail=false, extra:string[]=[]) {
  const {stdout,stderr,exitCode}=Bun.spawnSync([process.execPath,"--no-env-file",join(import.meta.dir,"offline.ts"),
    command,"--all",file("all"),"--at",file("at"),"--start","2026-12-31 10:01:00","--end","2026-12-31 10:04:00",
    ...(command==="run"?["--decisions",file("decisions")]:[]),...extra],{stdout:"pipe",stderr:"pipe"});
  const output=stdout.toString()+stderr.toString();
  expect(output).not.toMatch(/private-|\/Users\b|\/tmp\b|\.json\b|\.ts:\d+|secret-field/);
  expect(exitCode===0).toBe(!mustFail);
  return JSON.parse(output);
}

test("inspect 校验原件超集后按北京时间左闭右开裁剪，摘要绑定原件，报告不泄漏原文",()=>{
  const before=readFileSync(file("all"),"utf8");
  const r=run("inspect");
  expect(r.count).toBe(3);
  expect(r.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(Object.keys(r).sort()).toEqual(["count","digest"]);
  expect(run("inspect")).toEqual(r);
  writeFileSync(file("decisions"),JSON.stringify({digest:r.digest,decisions:labels}));
  const normal=run("run");
  expect(normal).toMatchObject({count:3,stored:3,todos:2,jobs:1,cards:1,approved:0,external:0,repeats:0});
  const approval=run("run",false,["--approve-fake-code","--silent-first","1"]);
  expect(approval).toMatchObject({count:3,todos:2,jobs:2,approved:1,fakeStarted:2,cards:0,external:0,repeats:0});
  expect(approval.rechecks).toEqual([expect.objectContaining({i:1,status:"registered"})]);
  expect(approval.unhandled).toEqual([]);
  expect(readFileSync(file("all"),"utf8")).toBe(before);
  expect(readdirSync(dir).sort()).toEqual(["all.json","at.json","decisions.json"]);
  const changed=example();
  changed.all.result.conversationMessagesList[0].messages[1].text="private-replaced";
  install(changed);
  expect(run("run",true).error).toBe("digest");
},15000);

test("不完整源、重复 ID、漏点名和非法窗口均终止，窗口外的坏输入也不能被掩盖",()=>{
  let x=example();x.all.paging.complete=false;install(x);
  expect(run("inspect",true).error).toBe("source");
  x=example();x.all.result.conversationMessagesList[0].messages[3].messageId="private-message-1";install(x);
  expect(run("inspect",true).error).toBe("source");
  x=example();x.at.items.push(x.at.items[0]);install(x);
  expect(run("inspect",true).error).toBe("source");
  x=example();x.at.items=[];install(x);
  expect(run("inspect",true).error).toBe("source");
  install(example());
  expect(run("inspect",true,["--start","2026-12-31 10:03:00"]).error).toBe("arguments");
  expect(run("inspect",true,["--approve-fake-code"]).error).toBe("arguments");
  writeFileSync(file("all"),"private-data-is-not-json");
  expect(run("inspect",true).error).toBe("input");
},15000);

test("必须逐条判读，不能漏行、重复、越界回指、混入额外字段或强行将闲聊设为静默试题",()=>{
  const {digest}=run("inspect");
  const withAction=(a:object)=>[{...labels[0],actions:[{kind:"follow",topic:"private-title",...a}]},...labels.slice(1)];
  for(const decisions of [labels.slice(1),[labels[1],labels[1],labels[2]],
    [...labels,{i:4,to:"wake"}],withAction({parent:1}),withAction({parent:2}),withAction({parent:"secret-field"}),
    withAction({parentItem:1}),withAction({kind:"secret-field"}),withAction({other:"secret-field"}),withAction({independent:"yes"}),
    [{...labels[0],to:"secret-field"},...labels.slice(1)],
    [{...labels[0],origin:"private-owner"},...labels.slice(1)]
  ]){
    writeFileSync(file("decisions"),JSON.stringify({digest,decisions}));
    expect(run("run",true).error).toBe("decisions");
  }
  writeFileSync(file("decisions"),JSON.stringify({digest,decisions:labels}));
  expect(run("run",true,["--silent-first","3"]).error).toBe("silent-first");
},25000);

test("CLI 后台复查只接受显式 track 和 ignore，输出匿名序号和计数",()=>{
  const {digest}=run("inspect");
  const decisions=labels.map(({i})=>({i,to:"keep",review:{kind:i===2?"track":"ignore",topic:"private-review"}}));
  writeFileSync(file("decisions"),JSON.stringify({digest,decisions}));
  expect(run("run").scheduled).toEqual([]);
  const r=run("run",false,["--review-background"]);
  expect(r.reviewTurns).toBe(1);
  expect(r.scheduled).toEqual([2]);
  expect(r.reviewIgnored).toEqual([1,3]);
  expect(r.background).toEqual([1,2,3]);
  expect(r.reviewProblems).toEqual([]);
  expect(r.jobs+r.todos+r.approved+r.external).toBe(0);
  decisions[1].review.kind="work";
  writeFileSync(file("decisions"),JSON.stringify({digest,decisions}));
  expect(run("run",true,["--review-background"]).error).toBe("decisions");
},15000);
