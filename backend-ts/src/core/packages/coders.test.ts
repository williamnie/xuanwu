import { expect, test } from "bun:test";
import { claudeStep, codexStep } from "./coders.ts";

/** Codex 吐出来的事件，照真跑一次抄下来的。 */
const line = (event: unknown) => codexStep(JSON.stringify(event));

test("看得出说了什么、跑了什么、用了多少，缓存的不重复算", () => {
  expect(line({ type: "thread.started", thread_id: "t1" })).toEqual({ thread: "t1" });
  expect(line({ type: "item.completed", item: { type: "agent_message", text: "改好了" } })).toEqual({ said: "改好了" });
  expect(line({ type: "item.started", item: { type: "command_execution", command: "npm test", exit_code: null } })).toEqual({ command: "npm test" });
  expect(line({ type: "item.completed", item: { type: "command_execution", command: "npm test", exit_code: 1 } })).toEqual({ ran: { command: "npm test", code: 1 } });
  expect(line({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5 } })).toEqual({ problem: "", used: { input: 20, cached: 80, output: 5, calls: 1 } });
});

test("出错说得出原因；中途断一下又接上的不算；不是事件的行不理", () => {
  expect(line({ type: "error", message: "Reconnecting" }).problem).toBe("Reconnecting");
  expect(line({ type: "turn.completed" }).problem).toBe("");
  expect(line({ type: "turn.failed", error: { message: "额度用完了" } }).problem).toBe("额度用完了");
  expect([codexStep("WARNING: x"), codexStep("{坏的"), line({ type: "以后新加的" })]).toEqual([{}, {}, {}]);
});

const claude = (event: unknown) => claudeStep(JSON.stringify(event));
test("Claude 的也一样看得懂；它自己派出去的小工说的话不算它说的", () => {
  expect(claude({ type: "system", subtype: "init", session_id: "s1" })).toEqual({ thread: "s1" });
  expect(claude({ type: "assistant", message: { content: [{ type: "text", text: "改好了" }] } })).toEqual({ said: "改好了" });
  expect(claude({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } })).toEqual({ command: "npm test" });
  expect(claude({ type: "assistant", parent_tool_use_id: "x", message: { content: [{ type: "text", text: "小工说的" }] } })).toEqual({});
  expect(claude({ type: "result", is_error: false, result: "改好了", usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 } })).toEqual({ problem: "", said: "改好了", used: { input: 12, cached: 90, output: 5, calls: 1 } });
  expect(claude({ type: "result", is_error: true, result: "登录过期了" }).problem).toBe("登录过期了");
  expect([claudeStep("不是事件"), claude({ type: "rate_limit_event" })]).toEqual([{}, {}]);
});
