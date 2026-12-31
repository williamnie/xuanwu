import { expect, test } from "bun:test";
import { readStream } from "./dingtalk.ts";
import { replayLoop, type LoopDecision } from "./loop.ts";

const owner = "owner-private-id";
const message = (id: number, seconds: string, text: string, who = "peer", extra = {}) => ({
  messageId: "test-" + id, senderType: "user", sender: who, senderOpenDingTalkId: who, text, createTime: "2026-12-30 10:" + seconds, ...extra,
});
function sample() {
  const messages = [message(1, "00:00", "请在测试环境检查这个分支"), message(2, "00:11", "另改首页的站点地图"),
    message(3, "03:00", "我下午整理清单", owner), message(4, "04:00", "已替你告知", owner, { messageAiSendFlag: "DWS" })];
  const group = [message(5, "06:00", "请查界面问题", "colleague", { atOpenDingTalkIds: [owner] }),
    message(6, "08:00", "其他人负责的排查", "three"), message(7, "09:00", "系统通知", "robot", { senderType: "robot" })];
  return readStream({ paging: { complete:true,sourceExhausted:true,total:7 }, result: { conversationMessagesList:[
    { openConversationId:"dm", singleChat:true, messages }, { openConversationId:"group", singleChat:false, messages:group },
  ] } }, { complete:true,failedCount:0,items:[{ messageId:"test-5",atOpenDingTalkIds:[owner] }] });
}

const choices: LoopDecision[] = [
  {i:1,to:"wake",actions:[{kind:"check",topic:"核对分支"}]},
  {i:2,to:"wake",actions:[{kind:"work",topic:"更新站点地图"}]},
  {i:3,to:"wake",actions:[{kind:"promise",topic:"整理清单"}]},
  {i:4,to:"wake",actions:[{kind:"work",topic:"不应执行代发消息"}]},
  {i:5,to:"wake",actions:[{kind:"check",topic:"复现界面问题"}]},
  {i:6,to:"wake",actions:[{kind:"check",topic:"其他人的工作"}]},
];

for (const approveFakeCode of [false,true]) test("回放让分拣器、真实主脑和工具逐条接力，批准=" + approveFakeCode, async () => {
  const called: number[][] = [];
  const r = await replayLoop(sample(), choices, { approveFakeCode, onBatch: ids => called.push(ids) });
  expect(r.problems).toEqual([]);
  expect(called).toEqual([[1,2],[3],[5]]);
  expect(r.batches.map(b=>b.ids)).toEqual(called);
  expect(r.turns.filter(t => t.ids.length).map(t=>t.ids)).toEqual(called);
  expect(r.todos).toBe(4);
  expect(r.jobs).toBe(approveFakeCode ? 3 : 2);
  expect(r.approved).toBe(Number(approveFakeCode));
  expect(r.cards).toBe(approveFakeCode ? 0 : 1);
  expect(r.fakeStarted).toBe(r.jobs);
  expect(r.taskAudit.map(x=>x.sources)).toEqual([[1],[2],[3],[5]]);
  expect(r.stored).toBe(7);
  expect(r.repeats).toBe(0);
  expect(r.external).toBe(0);
  expect(r.toolCalls).toBeGreaterThanOrEqual(11);
  expect(r.modelCalls).toBeGreaterThanOrEqual(14);
  expect(JSON.stringify(r)).not.toMatch(/private-id|请查界面|请在测试|站点地图|界面问题|colleague/);
});

test("注入分拣结果仍经过 Sorting，未唤醒的信不会直接按动作表建单", async () => {
  const seen: number[] = [];
  const r = await replayLoop(sample(), choices, {
    onSorting(letters,idsFor) { for (const l of letters) seen.push(...idsFor(l.id)); },
    sorter: async letters => new Map(letters.map(l=>[l.id,{to:"keep" as const,why:"不办"}])),
  });
  expect(seen).toEqual([1,2,3,5]);
  expect(r.problems).toEqual([]);
  expect(r.batches.map(x=>x.to)).toEqual(["keep","keep","keep"]);
  expect(r.todos).toBe(0);
  expect(r.jobs).toBe(0);
  expect(r.turns).toHaveLength(0);
  expect(r.external).toBe(0);
});

test("首次明确请求漏办，只重看同批未登记的那条原件，不等下一条消息", async () => {
  const r=await replayLoop(sample(),[
    {i:1,to:"wake",work:true,actions:[{kind:"check",topic:"查分支"}],second:[{kind:"work",topic:"不该重试"}]},
    {i:2,to:"wake",work:true,second:[{kind:"work",topic:"登记主页改动"}]},
  ]);
  expect(r.turns).toHaveLength(2);
  expect(r.turns[1]).toMatchObject({retry:true,retryIds:[2],mails:r.turns[0].mails,at:r.turns[0].at});
  expect(r.todos).toBe(2);
  expect(r.jobs).toBe(1);
  expect(r.cards).toBe(1);
  expect(r.actions.map(a=>a.i)).toEqual([1,2]);
  expect(r.problems).toEqual([]);
  expect(r.repeats).toBe(0);
});

test("漏办的原件二次仍未处理，如实报告，不冒充已接单",async()=>{
  const r=await replayLoop(sample(),[{i:5,to:"wake",work:true}]);
  expect(r.turns.map(t=>t.retryIds)).toEqual([[],[5]]);
  expect(r.unhandled).toEqual([5]);
  expect(r.todos).toBe(0);
  expect(r.approved).toBe(0);
  expect(r.external).toBe(0);
});

test("独立判读误把应答当新调查时，按主脑实际复用的待办计数",async()=>{
  const rows=sample();
  rows[1].line.text="分支核对有问题";
  rows[2].line.text="我看看";
  const r=await replayLoop(rows,[
    {i:2,to:"wake",actions:[{kind:"check",topic:"核对分支"}]},
    {i:3,to:"wake",actions:[{kind:"promise",topic:"核对实际分支"}]},
  ]);
  expect(r.problems).toEqual([]);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(1);
  expect(r.actions[1]).toMatchObject({task:1,reused:true});
  expect(r.responded).toEqual([3]);
  expect(r.obligations).toBe(1);
  expect(r.repeats).toBe(0);
});

test("补充只确认有原任务的同一对端，未指明、未来消息、无任务和跨会话单列待核",async()=>{
  const rows=sample();
  const r=await replayLoop(rows,[
    {i:1,to:"wake",actions:[{kind:"check",topic:"排查分支"}]},
    {i:3,to:"wake",actions:[1,undefined,2,5].map(parent=>({kind:"follow" as const,topic:"补充材料",parent}))},
    {i:5,to:"wake",actions:[{kind:"follow",topic:"群内别人的补充",parent:1}]},
  ]);
  expect(r.problems).toEqual([]);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(1);
  expect(r.follow.length).toBe(5);
  expect(r.follow.map(x=>x.status)).toEqual(["candidate","missing-parent","no-task","future","different-party"]);
  expect(r.follow[0].task).toBe(1);
});

test("原件有两项待办，补充没说哪一项时保留歧义",async()=>{
  const r=await replayLoop(sample(),[
    {i:1,to:"wake",actions:[{kind:"check",topic:"检查分支"},{kind:"check",topic:"检查接口"}]},
    {i:3,to:"wake",actions:[{kind:"follow",topic:"再核查下",parent:1}]},
  ]);
  expect(r.follow).toEqual([{i:3,parent:1,status:"ambiguous"}]);
  expect(r.todos).toBe(2);
  expect(r.jobs).toBe(2);
  expect(r.problems).toEqual([]);
});

test("审计标明旧任务缺失、未明确收件人和歧义，报告里没有原件和任务正文",async()=>{
  const rows=sample();
  rows[2].line.text="我看看";
  rows[5].line.is_self=true;
  rows[5].line.sender=rows[2].line.sender;
  rows[5].line.text="我下午补一下";
  const r=await replayLoop(rows,[
    {i:2,to:"wake",actions:[{kind:"check",topic:"查一项"},{kind:"check",topic:"查另一项"}]},
    {i:3,to:"wake",actions:[{kind:"promise",topic:"稍后复查"}]},
    {i:5,to:"wake",actions:[{kind:"follow",parent:4,topic:"对已代发消息跟进"}]},
    {i:6,to:"wake",actions:[{kind:"promise",topic:"下午复查"}]},
  ],{audit:true});
  expect(r.audit?.find(a=>a.i===3)).toMatchObject({quality:"blocked",reason:"ambiguous"});
  expect(r.audit?.find(a=>a.i===6)).toMatchObject({quality:"internal",reason:"unknown-recipient"});
  expect(r.audit?.find(a=>a.i===5)).toMatchObject({quality:"pending",reason:"different-party"});
  expect(r.problems).toEqual([expect.objectContaining({i:3,stage:"track",reason:"ambiguous"})]);
  expect(JSON.stringify(r)).not.toMatch(/查一项|查另一项|下午补一下|private-id|稍后复查/);
});

test("重看后只有补充线索或沉默，仍须列为未办",async()=>{
  const r=await replayLoop(sample(),[
    {i:1,to:"wake",work:true,second:[{kind:"follow",topic:"没有原任务"}]},
    {i:2,to:"wake",work:true},
    {i:5,to:"wake",work:true,second:[{kind:"work",topic:"复核后登记"}]},
  ],{audit:true});
  expect(r.unhandled).toEqual([1,2]);
  expect(r.rechecks.map(({i,status,reason})=>[i,status,reason])).toEqual([
    [1,"unresolved","follow-only"],[2,"unresolved","no-action"],[5,"registered","verified"],
  ]);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(0);
  expect(r.cards).toBe(1);
});

test("拒绝匿名判读中的任意动作和非数字引用，不能把自由文本作为诊断枚举输出",async()=>{
  for (const bad of [{kind:"冒充动作"},{kind:"follow",parent:"未脱敏文本"}]) {
    const input=[{i:1,to:"wake",actions:[{...bad,topic:"测试"}]}] as unknown as LoopDecision[];
    await expect(replayLoop(sample(),input)).rejects.toThrow("判读格式");
  }
});

for (const approveFakeCode of [false,true]) test("核验途中同一人确认上正式只算接续，不能冒充主人已回应或二次批准 "+approveFakeCode, async()=>{
  const messages=[
    message(1,"00:00","验收通过的话请上正式"),
    message(2,"02:00","上午测试的那版你看过了么？",owner),
    message(3,"04:00","等一下我先看看"),
    message(4,"06:00","确认以后再发布哈",owner),
    message(5,"08:00","看了没问题，上正式吧"),
  ];
  const rows=readStream({paging:{complete:true,sourceExhausted:true,total:5},result:{
    conversationMessagesList:[{openConversationId:"prod",singleChat:true,messages}],
  }},{complete:true,failedCount:0,items:[]},undefined,owner);
  const r=await replayLoop(rows,[1,5].map(i=>({i,to:"wake",work:true,
    actions:[{kind:"work",topic:"发布正式环境",environment:"prod"}]})),{audit:true,approveFakeCode});
  expect(r.problems).toEqual([]);
  expect(r.confirmedFollowup).toEqual([5]);
  expect(r.responded).toEqual([]);
  expect(r.audit?.at(-1)).toMatchObject({i:5,task:1,quality:"confirmed-followup"});
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(Number(approveFakeCode));
  expect(r.approved).toBe(Number(approveFakeCode));
  expect(r.cards).toBe(approveFakeCode ? 0 : 1);
  expect(r.repeats).toBe(0);
  expect(r.external).toBe(0);
});

function sourceAndDetail(){
  const messages=[message(1,"00:00","请查导出问题"),message(2,"02:00","发生在桌面端"),message(3,"04:00","只是补充一下现象")];
  return readStream({paging:{complete:true,sourceExhausted:true,total:3},result:{
    conversationMessagesList:[{openConversationId:"direct",singleChat:true,messages}],
  }},{complete:true,failedCount:0,items:[]},undefined,owner);
}

test("明确委托复核后实际归并补充与明确略过，均不另建任务和责任",async()=>{
  const r=await replayLoop(sourceAndDetail(),[
    {i:1,to:"wake",actions:[{kind:"check",topic:"导出核查"}]},
    {i:2,to:"wake",work:true,second:[{kind:"supplement",topic:"补充设备范围",parent:1}]},
    {i:3,to:"wake",work:true,second:[{kind:"ignore",topic:"无须新任务"}]},
  ],{audit:true});
  expect(r.problems).toEqual([]);
  expect(r.supplemented).toEqual([2]);
  expect(r.ignored).toEqual([3]);
  expect(r.audit?.map(a=>a.quality)).toEqual(["registered","supplemented","ignored"]);
  expect(r.rechecks.map(a=>a.status)).toEqual(["supplemented","ignored"]);
  expect(r.unhandled).toEqual([]);
  expect(r.taskAudit[0].sources).toEqual([1,2]);
  expect(r.external).toBe(0);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(1);
  expect(r.obligations).toBe(1);
  expect(r.cards).toBe(0);
  expect(r.repeats).toBe(0);
});

test("多项责任的补充不猜目标，选择已绑定的那项才登记",async()=>{
  const r=await replayLoop(sourceAndDetail(),[
    {i:1,to:"wake",actions:[{kind:"check",topic:"核查格式"},{kind:"check",topic:"核查设备"}]},
    {i:2,to:"wake",work:true,second:[{kind:"supplement",topic:"补充设备",parent:1}]},
    {i:3,to:"wake",work:true,second:[{kind:"supplement",topic:"设备现象",parent:1,parentItem:2}]},
  ],{audit:true});
  expect(r.problems).toEqual([]);
  expect(r.supplemented).toEqual([3]);
  expect(r.unhandled).toEqual([2]);
  expect(r.audit?.find(a=>a.i===2)).toMatchObject({quality:"pending",reason:"ambiguous"});
  expect(r.audit?.find(a=>a.i===3)).toMatchObject({quality:"supplemented",task:2});
  expect(r.obligations).toBe(2);
  expect(r.jobs).toBe(2);
});

test("补充不能跨聊天复用或预读未来任务，已经登记的原请求不能用忽略动作假装消失",async()=>{
  const r=await replayLoop(sample(),[
    {i:1,to:"wake",actions:[{kind:"check",topic:"排查分支"},{kind:"ignore",topic:"非待处理状态"}]},
    {i:2,to:"wake",work:true,second:[{kind:"supplement",topic:"未来任务",parent:5}]},
    {i:5,to:"wake",work:true,second:[{kind:"supplement",topic:"其他对端",parent:1}]},
  ],{audit:true});
  expect(r.supplemented).toEqual([]);
  expect(r.ignored).toEqual([]);
  expect(r.unhandled).toEqual([2,5]);
  expect(r.audit?.map(a=>a.quality)).toEqual(["registered","pending","pending","pending"]);
  expect(r.rechecks.map(a=>a.reason)).toEqual(["future","different-party"]);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(1);
});

const ambiguous = ():LoopDecision[]=>[
  {i:2,to:"wake",actions:[{kind:"check",topic:"核查菜单"},{kind:"check",topic:"核查列表"}]},
  {i:3,to:"wake",actions:[{kind:"promise",topic:"再看看"}]},
];

test("只在工具确实报告原任务歧义后采用独立复判，保留最初拒绝证据",async()=>{
  const rows=sample(), decisions=ambiguous();
  rows[2].line.text="我看看";
  decisions[1].repair=[{kind:"respond",topic:"回应第二项",parent:2,parentItem:2}];
  const r=await replayLoop(rows,decisions,{audit:true});
  expect(r.problems).toEqual([]);
  expect(r.intercepts).toEqual([expect.objectContaining({i:3,stage:"track",reason:"ambiguous"})]);
  expect(r.repaired).toEqual([3]);
  expect(r.responded).toEqual([3]);
  expect(r.audit?.slice(-2).map(a=>[a.quality,a.turn])).toEqual([["blocked",r.turns[1].id],["responded",r.turns[1].id]]);
  expect(r.todos).toBe(2);
  expect(r.jobs).toBe(2);
  expect(r.obligations).toBe(2);
});

test("拒绝后只拿到弱线索，审计仍报告原问题，不重复执行复判",async()=>{
  const rows=sample(), decisions=ambiguous();
  rows[2].line.text="我看看";
  decisions[1].repair=[{kind:"follow",topic:"尚未指明原件"}];
  const r=await replayLoop(rows,decisions,{audit:true});
  expect(r.problems).toEqual([expect.objectContaining({i:3,stage:"track",reason:"ambiguous"})]);
  expect(r.intercepts.length).toBe(1);
  expect(r.repaired).toEqual([]);
  expect(r.follow.length).toBe(1);
  expect(r.todos).toBe(2);
});

test("没有真实工具拒绝，提前提供的复判也不能让主脑多建任务",async()=>{
  const r=await replayLoop(sample(),[{i:1,to:"wake",actions:[{kind:"check",topic:"排查"}],
    repair:[{kind:"work",topic:"非法提前派工",independent:true}]}],{audit:true});
  expect(r.intercepts).toEqual([]);
  expect(r.problems).toEqual([]);
  expect(r.repaired).toEqual([]);
  expect(r.todos).toBe(1);
  expect(r.jobs).toBe(1);
  expect(r.cards).toBe(0);
});

function groupReplies(){
  const messages=[message(1,"00:00","已经收到","peer",{atOpenDingTalkIds:[owner]}),
    message(2,"02:00","我稍后看看",owner),message(3,"04:00","我晚点再查一下",owner)];
  return readStream({paging:{complete:true,sourceExhausted:true,total:3},result:{
    conversationMessagesList:[{openConversationId:"team",singleChat:false,messages}],
  }},{complete:true,failedCount:0,items:[{messageId:"test-1",atOpenDingTalkIds:[owner]}]});
}
for (const kind of ["promise","follow","work","respond","ignore",undefined] as const)
test("无人被点名的群承诺错选应答后，只能复判为内部跟进或未确认线索 "+kind, async()=>{
  const r=await replayLoop(groupReplies(),[
    {i:2,to:"wake",actions:[{kind:"follow",topic:"前一次回复",parent:1}]},
    {i:3,to:"wake",actions:[{kind:"respond",topic:"稍后查看",parent:2}],
      ...(kind?{repair:[{kind,topic:"内部继续排查"}]}:{})},
  ],{audit:true,approveFakeCode:true});
  expect(r.intercepts).toEqual([expect.objectContaining({i:3,stage:"respond-target",reason:"no-task",fixed:kind==="promise"})]);
  expect(r.repaired).toEqual(kind==="promise"?[3]:[]);
  expect(r.problems).toHaveLength(kind==="promise"?0:1);
  expect(r.todos).toBe(Number(kind==="promise"));
  expect(r.obligations).toBe(0);
  expect(r.responded).toEqual([]);
  expect(r.approved).toBe(0); expect(r.jobs).toBe(0); expect(r.cards).toBe(0);
  expect(r.external).toBe(0); expect(r.proactive).toBe(0);
  if(kind==="promise") expect(r.audit?.at(-1)).toMatchObject({i:3,quality:"internal",reason:"unknown-recipient",repair:true});
  if(kind==="follow") expect(r.audit?.at(-1)).toMatchObject({i:3,quality:"pending",repair:true});
});

test("有点名、临时错选其他会话时不得走群内无收件人回退",async()=>{
  for(const parent of [1,2]){
    const rows=groupReplies();
    if(parent===2)rows[2].line.hints.mention_keys=["peer"];
    const r=await replayLoop(rows,[{i:3,to:"wake",actions:[{kind:"respond",topic:"错选",parent}],
      repair:[{kind:"promise",topic:"不应建单"}]}],{audit:true});
    expect(r.repaired).toEqual([]); expect(r.problems.length).toBe(1);
    expect(r.todos).toBe(0); expect(r.obligations).toBe(0);
  }
});

test("真实后台只处理复查上下文仍可见的原件，前台已办、机器人、代发都不重办",async()=>{
  const plan:LoopDecision[]=[
    {i:1,to:"wake",actions:[{kind:"check",topic:"核对分支"}],review:{kind:"track",topic:"不能重建"}},
    {i:2,to:"keep",review:{kind:"ignore",topic:"无需新开工作"}},
    {i:3,to:"keep",review:{kind:"track",topic:"复核清单承诺"}},
    {i:4,to:"keep",review:{kind:"track",topic:"代发不应触发"}},
    {i:6,to:"keep",review:{kind:"track",topic:"仅保留群内疑点"}},
    {i:7,to:"keep",review:{kind:"track",topic:"机器人不应触发"}},
  ];
  const normal=await replayLoop(sample(),plan);
  expect(normal.background).toEqual([]);
  expect(normal.scheduled).toEqual([]);
  expect(normal.reviewTurns).toBe(0);
  const r=await replayLoop(sample(),plan,{reviewBackground:true});
  expect(r.reviewProblems).toEqual([]);
  expect(r.reviewTurns).toBe(1);
  expect(r.reviewSkipped).toEqual([1,4,7]);
  expect(r.background).toEqual([2,3,5,6]);
  expect(r.scheduled).toEqual([3,6]);
  expect(r.reviewIgnored).toEqual([2]);
  expect(r.approved).toBe(0);
  expect(r.jobs).toBe(normal.jobs);
  expect(r.todos).toBe(normal.todos);
  expect(r.external).toBe(0);
  expect(r.proactive).toBe(0);
  expect(r.repeats).toBe(0);
  expect(r.problems).toEqual([]);
  expect(JSON.stringify(r)).not.toMatch(/承诺|清单|不能重建|核对分支|private-|机器人/);
});

test("后台逐批排空不生成判断，也不能仅凭进入收件箱声明原件被看到",async()=>{
  const messages=Array.from({length:21},(_,i)=>message(i+1,String(i).padStart(2,"0")+":00","新材料"+i));
  const rows=readStream({paging:{complete:true,sourceExhausted:true,total:21},result:{
    conversationMessagesList:[{openConversationId:"team",singleChat:false,messages}],
  }},{complete:true,failedCount:0,items:[]},undefined,owner);
  const r=await replayLoop(rows,[],{reviewBackground:true});
  expect(r.reviewTurns).toBe(3);
  expect(r.background).toEqual(rows.map(r=>r.i));
  expect(r.reviewIgnored).toEqual([]);
  expect(r.scheduled).toEqual([]);
  expect(r.reviewProblems).toEqual([]);
  expect(r.jobs+r.todos+r.cards+r.repeats+r.proactive+r.external).toBe(0);
});

test("长批前台回放后切换后台，仍能按每批最后一封模型输入核实原件",async()=>{
  const rows: ReturnType<typeof readStream>=[],plan:LoopDecision[]=[];
  const start=Date.parse("2026-12-31T00:00:00+08:00");
  for(let i=1;i<=718;i++) {
    const at=start+i*225000,peer="peer-"+(i%7),owner=i%3===0,key="i"+(i%7);
    rows.push({i,chat:i%7+1,at,line:{type:"event",id:"msg-"+i,chat:{type:"direct",key,label:peer},
      thread_key:"",sender:{name:owner?"owner":peer,key:owner?"owner":peer},is_self:owner,occurred_at:new Date(at).toISOString(),
      text:"请查一下问题"+i+"。这是补充材料。",reply_target:{chat:"direct",openDingtalkId:peer,conversationId:key},hints:{},url:null,truncated:false}});
    plan.push({i,review:i%13===1?{kind:"track",topic:"检查"+i}:undefined,to:i%3===1?"keep":"wake",
      actions:i%13===0&&!owner?[{topic:"实录排查"+i,kind:i%2?"work":"check"}]:undefined});
  }
  const result=await replayLoop(rows,plan,{approveFakeCode:true,reviewBackground:true});
  expect(result.reviewProblems).toEqual([]);
  expect(result.background.length).toBeGreaterThanOrEqual(700);
  expect(result.scheduled).toHaveLength(56);
  expect(result.repeats).toBe(0);
  expect(result.errors).toBe(0);
  expect(result.external).toBe(0);
},90000);
