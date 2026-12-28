import { expect, test } from "bun:test";
import { pendingText, submitOnEnter } from "./agentConversation.ts";

test("只追加尚未出现在原对话中的续聊，不重复已落入对话的消息", () => {
  const message = { message_id: "a", status: "running", text: "继续" };
  expect(pendingText(message, [])).toBe("继续");
  expect(pendingText({ ...message, turn_seq: 1 }, [])).toBe("");
  expect(pendingText(message, [{ message_id: "a" }])).toBe("");
  expect(pendingText({ ...message, status: "failed" }, [])).toBe("");
  expect(pendingText(undefined, [])).toBe("");
});

test("回车发送，换行、中文输入法选词和长按回车不送出", () => {
  const enter = { key: "Enter", keyCode: 13, isComposing: false, repeat: false, shiftKey: false };
  expect(submitOnEnter(enter)).toBe(true);
  for (const change of [{ key: "a" }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }])
    expect(submitOnEnter({ ...enter, ...change })).toBe(false);
});
