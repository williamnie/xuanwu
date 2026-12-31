import { test, expect } from "bun:test";
import { readStream, simulate } from "./dingtalk.ts";

const self = "my-account";
const message = (n: number, from: string, text: string, extra = {}) => ({ sender: from, senderOpenDingTalkId: from, senderType: "user", messageId: "msg" + n,
  createTime: "2026-10-01 10:0" + n + ":00", text, ...extra });
const dm = [message(1,"peer","请把分支发布到测试"), message(3,self,"下午看看"),message(4,self,"已告知",{messageAiSendFlag:"DWS"})];
const group = [message(2,"peer","检查首页",{atOpenDingTalkIds:[self]}), message(5,"peer","请别人看",{atOpenDingTalkIds:["other"]}),
  message(6,"bot","请发布",{senderType:"robot"})];
const snapshot = { paging: { complete:true,sourceExhausted:true,truncated:false,total:6 }, result: { conversationMessagesList: [
  { openConversationId: "dm", singleChat:true, messages:dm }, { openConversationId: "group", singleChat:false, messages:group }] } };
const ats = { complete:true, failedCount:0,items:[{ messageId:group[0].messageId, atOpenDingTalkIds:[self] }] };

test("实录演练拒绝缺页、缺失点名、重复 ID 和不明身份", () => {
  expect(() => readStream({...snapshot,paging:{...snapshot.paging,truncated:true}},ats)).toThrow();
  expect(() => readStream(snapshot,{...ats,items:[{messageId:"notfound",atOpenDingTalkIds:[self]}]})).toThrow();
  expect(() => readStream(snapshot,{...ats,items:[]})).toThrow();
  const copy = structuredClone(snapshot);
  copy.result.conversationMessagesList[0].messages[1].messageId = "msg1";
  expect(() => readStream(copy,ats)).toThrow();
});

test("实录演练跑真实收件、分拣、登记和任务入口，重投消息不建重单，报告不带正文", async () => {
  const lines = readStream(snapshot, ats);
  const result = await simulate(lines, [
    { i: 1, to:"wake", actions:[{ kind:"work", topic:"dev" }] },
    { i: 2, to:"wake", actions:[{ kind:"work", topic:"web" }] },
    { i: 3, to:"wake", actions:[{ kind:"promise", topic:"check" }] },
  ]);
  expect(result.stored).toBe(6);
  expect(result.external).toBe(0);
  expect(result.obligations).toBe(3);
  expect(result.todos).toBe(3);
  expect(result.jobs).toBe(0);
  expect(result.cards).toBe(2);
  expect(result.repeats).toBe(0);
  expect(result.problems).toEqual([]);
  expect(result.batches.flatMap(b => b.ids)).toEqual([1,2,3]);
  expect(JSON.stringify(result)).not.toContain("请把分支");
  expect(JSON.stringify(result)).not.toContain("my-account");
});

test("未点名群只在后台核对，部署申请、调查和主人承诺分别计数", async () => {
  const extra = message(7,"peer","测试结果不对，再核对一遍");
  const copy = structuredClone(snapshot);
  copy.result.conversationMessagesList[0].messages.push(extra);
  copy.paging.total++;
  const r = await simulate(readStream(copy,ats),[
    { i:1,to:"wake",actions:[{kind:"work",topic:"部署到测试"}] },
    { i:2,to:"wake",actions:[{kind:"question",topic:"页面范围"}] },
    { i:3,to:"wake",actions:[{kind:"promise",topic:"稍后跟进"}] },
    { i:5,to:"wake",actions:[{kind:"check",topic:"其他人负责的检查"}] },
    { i:7,to:"wake",actions:[{kind:"check",topic:"核查部署结果"}] },
  ]);
  expect(r.jobs).toBe(1);
  expect(r.cards).toBe(1);
  expect(r.todos).toBe(4);
  expect(r.background).toContain(5);
  expect(r.background).not.toContain(4);
  expect(r.background).not.toContain(6);
  expect(r.omitted).toEqual([]);
  expect(r.repeats).toBe(0);
  expect(r.external).toBe(0);
});

test("同一分钟新增另一件事，核对的是两条原件各自的任务归属，不只看总数", async () => {
  const copy = structuredClone(snapshot);
  copy.result.conversationMessagesList[0].messages.push({...message(8,"peer","另改站点索引"),createTime:"2026-10-01 10:01:10"});
  copy.paging.total++;
  const r = await simulate(readStream(copy,ats),[
    { i:1,to:"wake",actions:[{kind:"work",topic:"部署到测试"}] },
    { i:2,to:"wake",actions:[{kind:"work",topic:"改站点索引"}] },
  ]);
  expect(r.todos).toBe(2);
  expect(r.cards).toBe(2);
  expect(r.taskAudit.map(x=>x.sources)).toEqual([[1],[2]]);
  expect(r.taskAudit.map(x=>x.responsibilities)).toEqual([1,1]);
  expect(r.taskAudit[0].group).not.toEqual(r.taskAudit[1].group);
  expect(r.problems).toEqual([]);
});

test("单独模拟批准只准打开假代码工人，重复点和重放均不增加执行", async () => {
  const r = await simulate(readStream(snapshot,ats),[
    { i:1,to:"wake",actions:[{kind:"work",topic:"部署到测试"}] },
    { i:2,to:"wake",actions:[{kind:"work",topic:"检查首页改动"}] },
  ], { approveFakeCode:true });
  expect(r.approved).toBe(2);
  expect(r.jobs).toBe(2);
  expect(r.fakeStarted).toBe(2);
  expect(r.cards).toBe(0);
  expect(r.problems).toEqual([]);
  expect(r.repeats).toBe(0);
  expect(r.external).toBe(0);
});

test("人工复判可把本人答应稍后核对接回原件，不能补成第二个待办或当作交付", async () => {
  const r = await simulate(readStream(snapshot,ats),[
    { i:1,to:"wake",actions:[{kind:"check",topic:"核对测试"}] },
    { i:3,to:"wake",actions:[{kind:"respond",topic:"答应核对",parent:1}] },
  ]);
  expect(r.todos).toBe(1);
  expect(r.obligations).toBe(1);
  expect(r.responded).toEqual([3]);
  expect(r.problems).toEqual([]);
  expect(r.external).toBe(0);
});
