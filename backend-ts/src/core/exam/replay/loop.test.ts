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
