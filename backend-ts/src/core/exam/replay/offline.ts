/**
 * 离线核验。只读传入的文件，不启动真实插件、模型或工作目录。
 *
 * bun --no-env-file offline.ts inspect --all all.json --at at.json --start '2026-12-30 10:00:00' --end '2027-01-01 10:00:00'
 * bun --no-env-file offline.ts run <相同四个参数> --decisions decisions.json [--approve-fake-code] [--silent-first 12] [--review-background]
 *
 * 判断文件为 {digest: inspect 返回的摘要, decisions: LoopDecision[]}。按北京时间左闭右开裁剪，
 * 消息取 readStream 的时序，从 1 起逐条判断。只可引用同一窗口内早于当前消息的序号。
 * 默认审批卡保持待确认，只有明确给出批准参数才允许在假世界中点一次。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { readStream } from "./dingtalk.ts";
import type { LoopDecision, replayLoop } from "./loop.ts";

type Command = { all:string; at:string; start:number; end:number; decisions?:string; approve:boolean; background:boolean; silent?:number };
type ErrorCode = "arguments"|"input"|"source"|"digest"|"decisions"|"silent-first"|"runtime";
type Row = ReturnType<typeof readStream>[number];
class Failure extends Error {
  constructor(readonly code:ErrorCode){ super(code); }
}
function requireValue(check:unknown, code:ErrorCode):asserts check {
  if (!check) throw new Failure(code);
}
const positive=(x:unknown):x is number=>typeof x==="number" && Number.isSafeInteger(x) && x>0;
const object=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==="object" && !Array.isArray(v);
const oneOf=(v:unknown,options:string[])=>typeof v==="string" && options.includes(v);
const allowed=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const nonEmpty=(x:unknown):x is string=>typeof x==="string" && !!x.trim();

function beijing(value:string) {
  requireValue(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value),"arguments");
  const iso=value.replace(" ","T"), time=Date.parse(iso+"+08:00");
  requireValue(Number.isFinite(time) && new Date(time+8*3600_000).toISOString().slice(0,19)===iso,"arguments");
  return time;
}
function args(argv:string[]):Command {
  const [verb,...rest]=argv;
  requireValue(verb==="inspect" || verb==="run","arguments");
  const options = new Map<string,string>();
  const keys=["--all","--at","--start","--end",...verb==="run"?["--decisions","--approve-fake-code","--silent-first","--review-background"]:[]];
  while (rest.length) {
    const name=rest.shift()!;
    requireValue(keys.includes(name) && !options.has(name),"arguments");
    const value=name==="--approve-fake-code" || name==="--review-background" ? "true":rest.shift();
    requireValue(nonEmpty(value) && !value.startsWith("--"),"arguments");
    options.set(name,value);
  }
  const get=(key:string)=>{const value=options.get(key);requireValue(value,"arguments"); return value;};
  const start=beijing(get("--start")),end=beijing(get("--end"));
  requireValue(end>start,"arguments");
  const n=options.get("--silent-first");
  if(n!==undefined) requireValue(/^[1-9]\d*$/.test(n) && positive(Number(n)),"arguments");
  return {all:resolve(get("--all")),at:resolve(get("--at")),start,end,
    decisions:verb==="run"?resolve(get("--decisions")):undefined, approve:options.has("--approve-fake-code"),background:options.has("--review-background"),silent:n?Number(n):undefined};
}
function load(path:string):unknown {
  try {
    requireValue(statSync(path).isFile(),"input");
    return JSON.parse(readFileSync(path,"utf8"));
  } catch { throw new Failure("input"); }
}

/** 先查整个导出，再切窗口。不能裁掉重复、缺页标记或未能回查的点名。 */
async function messages(config:Command) {
  const capture=load(config.all), mentions=load(config.at);
  requireValue(object(capture) && object(capture.paging) && object(capture.result) &&
    Array.isArray(capture.result.conversationMessagesList) && capture.success!==false &&
    capture.paging.complete===true && capture.paging.sourceExhausted===true &&
    positive(capture.paging.total) && (!("warnings" in capture.paging) ||
      Array.isArray(capture.paging.warnings) && !capture.paging.warnings.length),"source");
  requireValue(object(mentions) && mentions.success!==false && mentions.complete===true &&
    mentions.failedCount===0 && Array.isArray(mentions.items) && !mentions.hasMore && !mentions.truncated,"source");
  const unique=new Set<string>(),people=new Set<string>();
  for(const entry of mentions.items){
    requireValue(object(entry) && nonEmpty(entry.messageId) && !unique.has(entry.messageId) &&
      Array.isArray(entry.atOpenDingTalkIds) && entry.atOpenDingTalkIds.length && entry.atOpenDingTalkIds.every(nonEmpty),"source");
    if(!unique.size) for(const person of entry.atOpenDingTalkIds) people.add(person);
    else for(const person of people) if(!entry.atOpenDingTalkIds.includes(person)) people.delete(person);
    unique.add(entry.messageId);
  }
  requireValue(people.size===1,"source");
  const chats=new Set<string>();
  for(const chat of capture.result.conversationMessagesList){
    requireValue(object(chat) && nonEmpty(chat.openConversationId) && !chats.has(chat.openConversationId) &&
      typeof chat.singleChat==="boolean" && Array.isArray(chat.messages),"source");
    chats.add(chat.openConversationId);
    for(const message of chat.messages) requireValue(object(message) && nonEmpty(message.messageId) &&
      nonEmpty(message.senderOpenDingTalkId) && nonEmpty(message.createTime),"source");
  }
  const {readStream}=await import("./dingtalk.ts");
  const all=capture as unknown as Parameters<typeof readStream>[0];
  const at=mentions as unknown as Parameters<typeof readStream>[1];
  const {start,end}=config;
  try {
    const baseline=readStream(all,at);
    const ids=new Set(baseline.filter(r=>r.at>=start && r.at<end).map(r=>r.line.id));
    requireValue(ids.size>0,"source");
    // 窗外对端不能补齐窗口内只有本人发言的单聊。
    const conversationMessagesList=all.result.conversationMessagesList.map(c=>({...c,messages:c.messages.filter(m=>ids.has(m.messageId))}));
    return readStream({paging:{...all.paging,total:ids.size},result:{conversationMessagesList}},
      {...at,items:at.items.filter(m=>ids.has(m.messageId))},{start,end},[...people][0]);
  } catch { throw new Failure("source"); }
}
function judgment(input:unknown,digest:string,count:number):LoopDecision[] {
  requireValue(object(input) && allowed(input,["digest","decisions"]),"decisions");
  requireValue(input.digest===digest,"digest");
  const rows=input.decisions;
  requireValue(Array.isArray(rows) && rows.length===count,"decisions");
  const seen=new Set<number>();
  for (const row of rows) {
    requireValue(object(row) && allowed(row,["i","to","work","actions","second","repair","review"]) &&
      positive(row.i) && row.i<=count && !seen.has(row.i) && oneOf(row.to,["keep","report","wake"]) &&
      (row.work===undefined || typeof row.work==="boolean"),"decisions");
    if(row.review!==undefined) requireValue(object(row.review) && allowed(row.review,["kind","topic"]) &&
      oneOf(row.review.kind,["track","ignore"]) && nonEmpty(row.review.topic) && row.review.topic.length<=300,"decisions");
    seen.add(row.i);
    for (const list of [row.actions,row.second,row.repair]) {
      if (list===undefined) continue;
      requireValue(Array.isArray(list) && list.length<=24,"decisions");
      for (const item of list) {
        requireValue(object(item) && allowed(item,["kind","topic","parent","parentItem","segment","environment","independent"]) &&
          oneOf(item.kind,["check","work","question","promise","follow","respond","supplement","ignore"]) &&
          nonEmpty(item.topic) && item.topic.length<=300 && (item.environment===undefined || nonEmpty(item.environment) && item.environment.length<=300) &&
          (item.segment===undefined || positive(item.segment)) && (item.independent===undefined || typeof item.independent==="boolean") &&
          (item.parent===undefined || positive(item.parent) && item.parent<row.i) &&
          (item.parentItem===undefined || positive(item.parent) && positive(item.parentItem) && item.parentItem<=24),"decisions");
      }
    }
  }
  return (rows as LoopDecision[]).sort((a,b)=>a.i-b.i);
}

function silence(rows:Row[],choices:LoopDecision[],i:number) {
  const item=choices[i-1],line=rows[i-1]?.line;
  requireValue(item?.to==="wake" && item.work===true && item.actions?.some(a=>a.kind==="work" || a.kind==="check") &&
    line && !line.is_self && !line.hints.delegated && !line.hints.sender_type &&
    (line.chat.type==="direct" || line.hints.mentions_self===true),"silent-first");
  item.second=item.actions;
  item.actions=[];
}

const histogram=(keys:string[])=>{
  const counts:Record<string,number>=Object.create(null);
  for(const key of keys) counts[key]=(counts[key]??0)+1;
  return counts;
};
function summary(r:Awaited<ReturnType<typeof replayLoop>>) {
  const {stored,sources,todos,jobs,approved,cards,fakeStarted,external,repeats,obligations,errors,
    modelCalls,toolCalls,summaries,silent,proactive,responded,confirmedFollowup,supplemented,ignored,repaired,unhandled}=r;
  return {stored,sources,todos,jobs,approved,cards,fakeStarted,external,repeats,obligations,errors,
    modelCalls,toolCalls,summaries,silent,proactive,responded,confirmedFollowup,supplemented,ignored,repaired,unhandled,
    background:r.background,scheduled:r.scheduled,reviewIgnored:r.reviewIgnored,reviewProblems:r.reviewProblems,
    reviewSkipped:r.reviewSkipped,reviewTurns:r.reviewTurns,reviewCalls:r.reviewCalls,reviewToolCalls:r.reviewToolCalls,
    reviewSummaries:r.reviewSummaries,reviewObligations:r.reviewObligations,
    batches:r.batches.length,turns:r.turns.length,routes:histogram(r.batches.map(b=>b.to)),
    follow:histogram(r.follow.map(f=>f.status)),actions:histogram(r.actions.map(a=>a.kind)),
    quality:histogram((r.audit??[]).map(a=>a.quality)),
    pending:(r.audit??[]).filter(a=>a.quality==="pending").map(({i,reason})=>({i,reason})),
    problems:r.problems.map(({i,stage,reason})=>({i,stage,reason})),
    rechecks:r.rechecks.map(({i,status,reason})=>({i,status,reason})),
    intercepts:r.intercepts.map(({i,stage,reason,fixed})=>({i,stage,reason,fixed}))};
}

async function execute(config:Command) {
  const rows=await messages(config);
  const hash=createHash("sha256").update(JSON.stringify(["dingtalk.1",config.start,config.end]));
  for(const {i,line,at} of rows) hash.update("\n"+JSON.stringify([i,at,line]));
  const digest="sha256:"+hash.digest("hex"),count=rows.length;
  if(!config.decisions) return {digest,count};
  const choices=judgment(load(config.decisions),digest,count);
  if(config.silent) silence(rows,choices,config.silent);
  const {replayLoop}=await import("./loop.ts");
  const result=await replayLoop(rows,choices,{approveFakeCode:config.approve,audit:true,reviewBackground:config.background});
  return {digest,count,silentFirst:config.silent,approveFakeCode:config.approve,reviewBackground:config.background,...summary(result)};
}

// 独立进程不继承账号环境。假模型的会话文件和临时数据库随目录退出清理。
// 任意异常仅返回固定代码，禁止把输入、目录、插件错误和调用栈写入报告。
async function main(){
  let dir:string|undefined;
  const worker=process.env.XUANWU_OFFLINE_REPLAY==="1";
  try {
    if (worker) {
      const options=JSON.parse(readFileSync(0,"utf8")) as Command;
      console.log(JSON.stringify(await execute(options)));
      return;
    }
    const request=args(process.argv.slice(2));
    dir=mkdtempSync(resolve(tmpdir(),"xuanwu-offline-"));
    const result=spawnSync(process.execPath,["--no-env-file",import.meta.path],{
      cwd:dir,encoding:"utf8",input:JSON.stringify(request),stdio:["pipe","pipe","ignore"],timeout:180000,
      maxBuffer:4*1024*1024,env:{XUANWU_OFFLINE_REPLAY:"1",HOME:dir,TMPDIR:dir,PATH:"/usr/bin:/bin",
        TZ:"Asia/Shanghai",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0",
        BUN_CONFIG_NO_AUTO_INSTALL:"1",BUN_RUNTIME_TRANSPILER_CACHE_PATH:"0"},
    });
    const report=JSON.parse(result.stdout);
    if (result.status!==0) process.exitCode=1;
    console.log(JSON.stringify(report));
  } catch (e) {
    process.exitCode=1;
    console.log(JSON.stringify({error:e instanceof Failure ? e.code : "runtime"}));
  } finally {
    if(dir) rmSync(dir,{recursive:true,force:true});
  }
}
if(import.meta.main) await main();
