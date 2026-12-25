import { expect, test } from "bun:test";
import { codexStep } from "./codex.ts";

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
