import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mapHistory } from "../../../../plugins/dingtalk/map.ts";
import { validateSourceEventLine, type SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { FakeClock } from "../../clock.ts";
import type { Mail } from "../../inbox.ts";
import { chatPackage } from "../../packages/chat.ts";
import type { plugged } from "../../packages/plugged.ts";
import { modelSorter } from "../../packages/sorter.ts";
import type { To, Sorter } from "../../sort.ts";
import type { Turn } from "../../turn.ts";
import { buildTools } from "../../tools.ts";
import { bench } from "../bench.ts";
import { fauxBrain } from "../faux.ts";
import { commitmentContext, scanCommitments } from "../../perception/commitments/index.ts";
import { segments } from "../../perception/chat/evidence.ts";

type Captured = { messageId: string; senderOpenDingTalkId: string; createTime: string; openConversationId?: string };
type Capture = {
  paging: { complete: boolean; sourceExhausted: boolean; total: number; truncated?: boolean; hasMore?: boolean; warnings?: unknown[] };
  result: { conversationMessagesList: { messages: Captured[]; openConversationId: string; title?: string; singleChat: boolean }[] };
};
type Mentions = { complete: boolean; failedCount: number; items: {messageId:string; atOpenDingTalkIds:string[]}[] };
type Row = { i: number; chat: number; at: number; line: SourceEventLine };
export type Action = { kind: "work" | "check" | "promise" | "question" | "follow" | "respond"; topic: string; parent?: number; parentItem?: number; segment?: number; environment?: string };
export type Decision = { i: number; to: To; actions?: Action[] };

/** 只接受已读完全部分页的本地副本。账号来自单独的点名列表或外层已核实的身份，不靠人名匹配。 */
export function readStream(snapshot: Capture, ats: Mentions, bounds?: { start: number; end: number }, verified?: string): Row[] {
  const { paging, result } = snapshot;
  if (!paging.complete || !paging.sourceExhausted || paging.hasMore || paging.truncated || paging.warnings?.length ||
    !ats.complete || ats.failedCount) throw Error("未取全");
  const ids = new Set(ats.items[0]?.atOpenDingTalkIds);
  for (const row of ats.items) for (const id of ids) if (!row.atOpenDingTalkIds.includes(id)) ids.delete(id);
  const me = verified || (ids.size === 1 && [...ids][0]);
  if (!me || ats.items.some(row => !row.atOpenDingTalkIds.includes(me))) throw Error("账号不明");
  const seen = new Set<string>(), lines: Row[] = [];
  for (const [idx, chat] of result.conversationMessagesList.entries()) {
    const key = chat.openConversationId, type = chat.singleChat ? "direct" : "group";
    if (!key) throw Error("缺少会话标识");
    const peers = new Set(chat.messages.map(m => m.senderOpenDingTalkId).filter(id => id && id !== me));
    const reply_target = { chat: type, conversationId:key, ...(chat.singleChat && peers.size === 1 ? { openDingtalkId: [...peers][0] } : {}) };
    for (const message of chat.messages) {
      const { messageId, createTime, openConversationId } = message;
      if (!messageId || seen.has(messageId) || openConversationId && openConversationId !== key) throw Error("重复或错会话");
      seen.add(messageId);
      const time = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(createTime) ? createTime.replace(" ","T") + "+08:00" : createTime;
      const at = Date.parse(time);
      if (!Number.isFinite(at) || bounds && (at < bounds.start || at >= bounds.end)) throw Error("时间越界");
      const [raw] = mapHistory({ messages: [{...message,createTime:time}] }, {
        chat:{key,type,label:chat.title},reply_target,start:time,end:time,limit:1 },[me]);
      const parsed = validateSourceEventLine(raw);
      if (!parsed.ok) throw Error("原件转换失败 " + seen.size + " " + parsed.reason);
      lines.push({ i:0, at, chat:idx+1, line:parsed.event });
    }
  }
  const mentioned = new Set(ats.items.map(item => item.messageId));
  if (lines.length !== paging.total || [...mentioned].some(id => !seen.has(id))) throw Error("总数或点名不符");
  for (const row of lines) if (row.line.chat.type === "group" && mentioned.has(row.line.id) !== !!row.line.hints.mentions_self)
    throw Error("点名结果不一致");
  return lines.sort((a,b) => a.at-b.at || a.chat-b.chat).map((row,i) => ({...row,i:i+1}));
}

type Link = ReturnType<typeof plugged>;
type Hooks = Parameters<Link["listen"]>[0];
const rank = { keep: 0, report: 1, wake: 2 };

/**
 * 把独立判断作为离线模型回执送回真实分拣器。时间只往前，先处理已到的批次。
 * 只运行三个固定工具。代码工作进入隔离审批卡，不伪造同意；调查用假执行器。
 * 输出只含计数和这次排序的匿名序号，禁止写出正文、名称、目标、凭据、路径。
 */
export async function simulate(rows: Row[], choices: Decision[], options: {approveFakeCode?: boolean} = {}) {
  if (!rows.length) throw Error("没有输入");
  const model = await fauxBrain([], "offline-sort");
  const sort = modelSorter(model.brain);
  const clock = new FakeClock(rows[0].at);
  let hooks!: Hooks, flush!: (key: string) => void, external = 0;
  const deny = () => { external++; throw Error("禁止访问外部"); };
  const link = { source:{ catch_up:"history" }, listen(h: Hooks) { hooks=h; h.up("exercise:owner"); return () => {}; },
    history:deny, person:deny, send:deny, media:deny } as unknown as Link;
  const index = new Map(rows.map(row => [row.line.id,row]));
  const byId = new Map(choices.map(d => [d.i,d]));
  if (byId.size !== choices.length || choices.some(d => !rows[d.i-1] || !Object.hasOwn(rank, d.to))) throw Error("无效判断");
  const batches: { ids: number[]; to: To; mail: number }[] = [];
  const problems: { i:number; stage:string }[] = [];
  const sorter: Sorter = async (letters,desk,signal) => {
    const out = letters.map(({id}) => {
      const from = core.store.all<{ native_id:string }>("select s.native_id from source_inbox i join source_events s on s.id=i.source_id where i.inbox_id=? order by s.id",id);
      const ids = from.flatMap(r => index.get(r.native_id)?.i ?? []);
      const to = ids.reduce<To>((prev,i) => {
        const next = byId.get(i)?.to ?? "keep";
        return rank[prev] >= rank[next] ? prev : next;
      },"keep");
      batches.push({ids,to,mail:id});
      return {id,to,why:"离线判读"};
    });
    model.add(say(JSON.stringify(out)));
    return sort(letters,desk,signal);
  };
  const b = await bench({ clock, sorter });
  const {core} = b;
  let approved = 0;
  const db = core.store;
  core.loop.kick = () => {};
  const n = (table:string) => Number(db.get("select count(*) n from " + table)!.n);
  try {
    core.plug(chatPackage({ plugin:"dingtalk",name:"钉钉",work:b.dir,dir:b.dir,home:b.dir,clock,
      settings:{on:true,set:{}},quiet:[3600000,3600000],catchUpAfter:3600000,link,onFlush(f){flush=f;} }));
    const tools = buildTools(core);
    const call = async (name: "save_todo"|"update_matter"|"job_code"|"job_research", args:Record<string,unknown>) => {
      const answer = await tools.find(t => t.name === name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
      return !answer.isError && !JSON.stringify(answer.content).includes("没做");
    };
    const done = new Set<number>(), responded: number[] = [];
    const actions: { i:number; kind:Action["kind"]; task?: number; job?: number; card?: number }[] = [];
    const process = async () => {
      core.sorting.kick();
      await core.sorting.idle();
      for (const {ids,mail,to} of batches) {
        if (done.has(mail)) continue;
        done.add(mail);
        const m = db.get<Mail>("select * from inbox where id=?",mail)!;
        if (m.route !== to || !ids.length) problems.push({i: ids[0] ?? 0,stage:"route"});
        if (to !== "wake") continue;
        core.inbox.take([mail]); core.inbox.read([mail]);
        for (const i of ids) for (const a of byId.get(i)?.actions ?? []) {
          const row = rows[i-1];
          if (a.kind === "follow") { actions.push({ i,kind:a.kind }); continue; }
          const sourceId = db.get("select s.id from source_inbox x join source_events s on x.source_id=s.id where x.inbox_id=? and s.native_id=?", mail,row.line.id)?.id;
          const t: Turn = { id:core.journal.newTurn("模拟办理"),from:m.who,channel:m.channel,name:m.name,
            mails:[m],followsUp:!!m.follows_up,startedAt:clock.now(),did:[],tools:0 };
          core.loop.current = t;
          const old = n("todos"), jobs = n("jobs"), cards = core.gate.open().length;
          const goal = a.topic;
          if (a.kind === "respond") {
            // 原件序号来自判读文件，只作定位。关系必须由正式工具重新核对，不能直接回填责任状态。
            const prior = a.parent && a.parent < i ? rows[a.parent-1] : undefined;
            const previous = prior ? db.all<{ mid:string; id:string }>(`select lower(hex(o.matter_id)) mid,o.id
              from matter_obligations o join source_events s on s.id=o.request_id
              where s.native_id=? and s.source='dingtalk' and s.unavailable is null order by o.rowid`, prior.line.id) : [];
            const ob = a.parentItem ? previous[a.parentItem-1] : previous.length===1 ? previous[0] : undefined;
            if (!ob || !sourceId || !await call("update_matter",{sourceId,operation:"respond",obligationId:ob.id,
              matterId:"matter:v1:"+ob.mid,reason:goal}) ||
              !db.get("select 1 from matter_obligations where lower(hex(matter_id))=? and id=? and progress='responded'",ob.mid,ob.id))
              problems.push({i,stage:"respond"});
            else responded.push(i);
            continue;
          }
          const key = segments(row.line.text)?.[a.segment ? a.segment-1 : 0]?.id;
          if (!sourceId || !await call("update_matter",{ sourceId, operation:"track", goal, reason:"分拣演练",
            ...(key ? {segmentId:key}:{}), ...(a.environment ? {environment:a.environment}:{}) })) { problems.push({i,stage:"track"}); continue; }
          if (!await call("save_todo",{ sourceId, title:goal,want:goal,next:"do_now",next_step:"核实需求" }) || n("todos") !== old+1) {
            problems.push({i,stage:"todo"}); continue;
          }
          const task = Number(db.get("select max(id) id from todos")!.id);
          if (a.kind === "work" || a.kind === "check") {
            const ok = await call(a.kind === "work" ? "job_code" : "job_research", {task:goal, todo:"T"+task});
            if (!ok || jobs === n("jobs") && cards === core.gate.open().length) problems.push({i,stage:"job"});
          }
          if (options.approveFakeCode && a.kind === "work") {
            const card = core.gate.open().find(p => p.action === "job_code" && p.state === "card" && p.todo === task);
            if (!core.options.simulated || core.changes || !card || !core.gate.approve(card.id) || core.gate.approve(card.id)) {
              problems.push({i,stage:"approval"});
            } else {
              approved++;
              await b.settle();
              if (n("jobs") !== jobs+1 || !b.world.jobs.has("J"+n("jobs"))) problems.push({i,stage:"launch"});
            }
          }
          actions.push({ i, kind:a.kind, task, job: n("jobs")>jobs ? n("jobs") : undefined,
            card: core.gate.open().length > cards ? core.gate.open().length : undefined });
        }
        core.loop.current = undefined;
        core.inbox.done([mail]);
      }
    };
    const pending = new Map<string,{ first:number; due:number }>();
    const until = async (at:number) => {
      for (const [key,{due}] of [...pending].filter(([,p])=>p.due<=at).sort((a,b)=>a[1].due-b[1].due)) {
        clock.set(due); flush(key); pending.delete(key); await process();
      }
    };
    for (const {at,line} of rows) {
      await until(at);
      clock.set(at); hooks.event(line,"exercise:owner");
      const key = line.chat.key;
      const first = pending.get(key)?.first ?? at;
      pending.set(key,{ first,due:Math.min(first+180000,at+45000) });
      if (core.sorting.busy) await process();
    }
    await until(Infinity);
    const before = [n("todos"),n("jobs"),n("inbox"),n("source_events"),n("matter_obligations"),n("grants")];
    for (const {line} of rows) hooks.event(line,"exercise:owner");
    for (const key of new Set(rows.map(r=>r.line.chat.key))) flush(key);
    await process();
    const after = [n("todos"),n("jobs"),n("inbox"),n("source_events"),n("matter_obligations"),n("grants")];
    // 单独推进到后台巡视。原件进了复查提示才算找到，不把“主库存了”当成“主脑看了”。
    const background = new Set<number>();
    clock.set(clock.now()+601_000);
    for (let cycle=0; cycle<rows.length+1; cycle++) {
      scanCommitments(core);
      const m = db.get<Mail>("select * from inbox where who='self' and channel='承诺复查' and state='new' order by id limit 1");
      if (!m) {
        if (db.get("select 1 from source_events where analysis='pending' and origin in ('owner','other') and kind='chat' and received_at<=? and id not in (select source_id from commitment_checks) limit 1",clock.now()-600000) && cycle<rows.length) continue;
        break;
      }
      core.inbox.take([m.id]); core.inbox.read([m.id]);
      const turn: Turn = { id:core.journal.newTurn("复查"), from:"self", channel:m.channel,name:m.name,
        mails:[m], followsUp:false,startedAt:clock.now(),did:[],tools:0 };
      for (const text of commitmentContext(core,turn).split("\n")) {
        if (!text.startsWith('{"sourceId":')) continue;
        const id = JSON.parse(text).sourceId;
        const ref = db.get("select s.native_id from source_inbox i join source_events s on s.id=i.source_id where i.inbox_id=? and s.id=?",m.id,id);
        const row = ref && index.get(ref.native_id);
        if (row) background.add(row.i);
      }
      core.inbox.done([m.id]);
    }
    const direct = new Set(batches.flatMap(b=>b.ids));
    const omitted = choices.filter(d=>d.to==="wake" && !direct.has(d.i) && !background.has(d.i)
      && !rows[d.i-1].line.hints.delegated && !rows[d.i-1].line.hints.sender_type).map(d=>d.i);
    const groups = new Map<string,number>();
    const taskAudit = actions.filter(a => a.task).map(a => {
      const linked = db.all<{mid:string; native:string}>(`select distinct lower(hex(m.matter_id)) mid,s.native_id native
        from matter_links m join matter_events e on e.matter_id=m.matter_id join source_events s on s.id=e.source_id
        where m.role='owner' and m.entity_type='todo' and m.entity_id=? and m.to_rev is null and s.kind='chat'
        and e.status!='superseded' order by s.id`,String(a.task));
      const sources = linked.flatMap(l=>index.get(l.native)?.i ?? []);
      const unique = new Set(linked.map(row=>row.mid));
      const mid = linked[0]?.mid;
      if (mid && !groups.has(mid)) groups.set(mid,groups.size+1);
      if (!sources.includes(a.i) || unique.size!==1) problems.push({i:a.i,stage:"association"});
      if (a.job && !db.get(`select 1 from matter_links where entity_type='job' and entity_id=? and role='owner'
        and to_rev is null and lower(hex(matter_id))=?`,String(a.job),mid ?? "")) problems.push({i:a.i,stage:"job-association"});
      const responsibilities = mid ? db.get("select count(*) n from matter_obligations where lower(hex(matter_id))=?",mid)?.n : 0;
      return {i:a.i, task:a.task, group:mid ? groups.get(mid) : undefined, sources, responsibilities:Number(responsibilities)};
    });
    const raw = new Database(join(b.dir,"dingtalk.db"),{readonly:true});
    try {
      const kept = new Map((raw.query("select source,mine,call from messages").all() as {source:string;mine:number;call:number}[]).map(m=>[m.source,m]));
      const received = rows.map(({i,line})=>({i,mine:kept.get(line.id)?.mine,call:kept.get(line.id)?.call}));
      return { stored:kept.size, received, external, approved, responded, fakeStarted:b.world.jobs.size, batches, actions, problems, taskAudit, background:[...background], omitted, todos:n("todos"), jobs:n("jobs"),
        cards:core.gate.open().length, sources:n("source_events"), obligations:n("matter_obligations"),
        repeats:after.reduce((sum,v,i)=>sum+Math.abs(v-before[i]),0) };
    } finally {raw.close();}
  } finally { b.dispose(); }
}
