import { expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { fauxBrain } from "../faux.ts";
import { chatDesk } from "../chatDesk.ts";
import { freshRun } from "./fresh.ts";
import { attention, failureReason, REASONS } from "./outcomes.ts";

test("失败原因只有固定几类，认不出的归到 unknown，不带原文、编号和参数", () => {
  for (const [text, reason] of [
    ['Validation failed for tool "save_todo":\n  - title: 秘密', "bad_arguments"], ["Tool secret_tool not found", "unavailable"],
    ["没做：E12 不是这一轮能用的原件。本轮可用的原件是 E13", "source"], ["没做：T3 没改。E5 还没核实和它有关", "source"],
    ["没做：事项版本已变化，请重新核对", "stale"], ["没做：只有主人可以直接停止", "authority"], ["没做：还没有卡，主人没有东西可点", "precondition"],
    ["没做：只有主人可以直接停止。原请求人提出业务暂停时，用 guide_job 联系对应的原执行者", "authority"], ["没做：只有主人能直接改变范围、暂停、恢复或结单", "authority"],
    ["没做：未核实主人向当事人作出的答复", "source"],
    ["没做：这次的活只是查证，原请求要的事还没办", "precondition"], ["这一回合用工具的次数到上限了，先收尾", "limit"],
    ["没做：张三的秘密合同", "refused_unknown"], ["ENOENT: /home/me/secret", "execution"], ["", "unknown"], [null, "unknown"],
  ] as const) {
    expect([text, failureReason(text)]).toEqual([text, reason]);
    expect(REASONS).toContain(failureReason(text));
  }
});

test("回放结果把失败原因和原来的次数并列给出，不含原话", async () => {
  const event: SourceEventLine = { type: "event", id: "e1", text: "帮我核实样片", chat: { key: "g", label: "小组", type: "group" }, sender: { name: "甲", key: "p1" }, thread_key: "", is_self: false,
    url: null, reply_target: { chat: "group", conversationId: "g" }, truncated: false, occurred_at: new Date(Date.UTC(2026, 11, 30, 10)).toISOString(), hints: { mentions_self: true, mention_keys: ["me"] } };
  const helper = await fauxBrain([say('[{"id":1,"to":"wake","work":[1]}]')], "helper-dry");
  const use = (name: string, args: Parameters<typeof call>[1]) => say([call(name, args)], { stopReason: "toolUse" });
  const main = await fauxBrain([use("save_todo", { id: "T9", known: "样片" }), use("save_todo", { title: 1, 样片: {} } as never), use("tell_owner", { reply: "just_fyi", text: "样片来了" }),
    use("tell_owner", { reply: "just_fyi", text: "样片来了。" }), say("")], "main-dry");
  const r = await freshRun([event], { main: main.brain, helper: helper.brain });
  const failed = r.tools.filter(one => one.result === "failed").reduce((n, one) => n + one.n, 0);
  expect(failed).toBeGreaterThan(0);
  expect(r.failures.reduce((n, one) => n + one.n, 0)).toBe(failed);
  for (const one of r.failures) expect(REASONS).toContain(one.reason);
  expect(r.notices).toBe(1);
  expect(r.attention).toMatchObject({ messages: 1, questions: 0, openDecisions: 0, openCards: 0, staleDrafts: 0, held: 0, sameWordingRows: 0, suppressed: 1 });
  expect(JSON.stringify(r)).not.toContain("样片");
});

test("主动消息、真正等主人定的、过期草稿、留着汇报的和重复的，各算各的", async () => {
  const x = await chatDesk();
  try {
    const { ids: [a, z] } = await x.receive(["帮我核对合同", "请检查图片"]);
    await x.track(a, "核对合同"); await x.track(z, "检查图片");
    await x.use("ask_owner", { text: "先看哪份？", about: "顺序", choices: ["合同", "图片"], sourceId: a });
    await x.use("ask_owner", { text: "先看哪份？", choices: ["合同", "图片"], sourceId: a });
    await x.use("tell_owner", { reply: "just_fyi", text: "晚点说", when: "next_report" });
    await x.use("tell_owner", { reply: "draft", text: "拟好了", reply_text: "图片没问题。", sourceId: z });
    expect(attention(x.core)).toEqual({ messages: 2, questions: 1, openDecisions: 2, openCards: 1, staleDrafts: 0, held: 1, sameWordingRows: 0, suppressed: 1 });
    x.db.run("update matter_outbox set state='stale'"); x.db.run("update grants set state='void'");
    expect(attention(x.core)).toMatchObject({ openCards: 0, staleDrafts: 1 });
  } finally { x.b.dispose(); }
});
