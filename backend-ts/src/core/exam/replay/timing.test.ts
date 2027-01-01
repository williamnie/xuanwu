import { expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { fauxBrain } from "../faux.ts";
import { freshRun } from "./fresh.ts";

const start = Date.UTC(2026, 11, 30, 10);
type Who = "甲" | "乙" | "主人";
const line = (n: number, second: number, who: Who, text: string, more: { at?: boolean; chat?: string; hints?: Record<string, unknown> } = {}): SourceEventLine => ({
  type: "event", id: "e" + n, text, chat: { key: more.chat ?? "g", label: "小组" + (more.chat ?? ""), type: "group" }, sender: { name: who, key: who === "主人" ? "me" : "p-" + who }, thread_key: "", is_self: who === "主人",
  url: null, reply_target: { chat: "group", conversationId: more.chat ?? "g" }, truncated: false, occurred_at: new Date(start + second * 1000).toISOString(), hints: { mentions_self: !!more.at, mention_keys: more.at ? ["me"] : [], ...more.hints } });

/** 每一轮在第几秒开的，那时看得到什么。 */
async function play(events: SourceEventLine[], first = [say("")]) {
  const seen: string[] = [], turns: number[] = [];
  const helper = await fauxBrain(events.map(() => ctx => {
    const ids = [...JSON.stringify(ctx.messages).matchAll(/—— id (\d+) ——/g)].map(one => Number(one[1]));
    return say(JSON.stringify(ids.map(id => ({ id, to: "wake" }))));
  }), "helper-dry");
  const main = await fauxBrain([ctx => { seen.push(JSON.stringify(ctx.messages)); return first[0]; }, ...first.slice(1),
    ...Array.from({ length: events.length * 4 }, () => (ctx: { messages: unknown }) => { seen.push(JSON.stringify(ctx.messages)); return say(""); })], "main-dry");
  await freshRun(events, { main: main.brain, helper: helper.brain }, { progress: p => { while (turns.length < p.turns) turns.push((p.at - start) / 1000); } });
  return { turns, seen };
}

test("没找主人的群友插话不推迟先前那条，45 秒开的那一轮看不到 60 秒主人才回的话", async () => {
  const { turns, seen } = await play([line(1, 0, "甲", "帮我核对样片", { at: true }), line(2, 40, "乙", "中午吃什么"), line(3, 60, "主人", "我已经核过了")]);
  expect(turns[0]).toBe(45);
  expect(seen[0]).toContain("帮我核对样片");
  expect(seen[0]).not.toContain("我已经核过了");
});

test("同一个人接着说、主人接话，照正式规则顺延；一直说最多攒 180 秒", async () => {
  const more = await play([line(1, 0, "甲", "帮我核对样片", { at: true }), line(2, 40, "甲", "颜色也看一下"), line(3, 300, "乙", "散了")]);
  expect(more.turns[0]).toBe(85);
  expect(more.seen[0]).toContain("颜色也看一下");
  expect((await play([line(1, 0, "甲", "帮我核对样片", { at: true }), line(2, 30, "主人", "我看看"), line(3, 300, "乙", "散了")])).turns[0]).toBe(75);
  const long = await play([0, 40, 80, 120, 160, 200].map((at, i) => line(i + 1, at, "甲", "第" + i + "句", { at: !i })));
  expect(long.turns[0]).toBe(180);
  expect(long.seen[0]).toContain("第4句");
  expect(long.seen[0]).not.toContain("第5句");
});

test("各个会话各等各的；最后一条后面没有新消息也会到点送出，没找主人的群聊不开回合", async () => {
  const two = await play([line(1, 0, "甲", "看样片", { at: true }), line(2, 20, "乙", "看海报", { at: true, chat: "h" })]);
  expect(two.turns).toEqual([45, 65]);
  expect((await play([line(1, 0, "乙", "中午吃什么"), line(2, 10, "甲", "面")])).turns).toEqual([]);
});

test("引用在办原件的补充当场就送，不留下过期的计时", async () => {
  const track = say([call("update_matter", { sourceId: 1, operation: "track", reason: "同事交代", goal: "核对样片" })], { stopReason: "toolUse" });
  const save = say([call("save_todo", { sourceId: 1, title: "核对样片", want: "样片正确", next: "do_now", next_step: "检查" })], { stopReason: "toolUse" });
  const { turns } = await play([line(1, 0, "甲", "帮我核对样片", { at: true }), line(2, 600, "甲", "先别核对了", { at: true, hints: { quoted_message_id: "e1" } }), line(3, 620, "乙", "好"), line(4, 900, "乙", "看海报", { at: true })], [track, save, say("")]);
  expect(turns.slice(0, 3)).toEqual([45, 600, 945]);
});
