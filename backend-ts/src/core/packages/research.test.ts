import { expect, test } from "bun:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Brain } from "../model.ts";
import { researchPackage } from "./research.ts";

/** 第 2 步考题：上网调研的子 agent。它只拿到交代单和搜索，随时叫得停，查不成照实说。 */
type Ask = { context: any; options: any; reply(text: string): void; fail(why: string): void };
function fakeBrain() {
  const asks: Ask[] = [];
  const brain = { model: { id: "假的", api: "x", provider: "x" }, thinking: "low", online: true, failures: 0, runtime: {
    streamSimple(_model: unknown, context: unknown, options: any) {
      const stream = createAssistantMessageEventStream();
      const message = (over: object) => ({ role: "assistant", content: [], api: "x", provider: "x", model: "假的", usage: {}, timestamp: 0, stopReason: "stop", ...over }) as any;
      const fail = (why: string, reason: "error" | "aborted" = "error") => stream.push({ type: "error", reason, error: message({ stopReason: reason, errorMessage: why }) });
      options.signal?.addEventListener("abort", () => fail("停了", "aborted"));
      asks.push({ context, options, fail, reply: text => stream.push({ type: "done", reason: "stop", message: message({ content: [{ type: "text", text }] }) }) });
      return stream;
    },
  } } as unknown as Brain;
  return { brain, asks };
}
function start(brain: Brain) {
  const worker = researchPackage(brain).workers![0];
  return (task: string) => {
    const got: { done?: [boolean, string]; progress: string[] } = { progress: [] };
    return { got, ...worker.start({ id: "J1", task, progress: text => { got.progress.push(text); }, finish: (ok, text) => { got.done = [ok, text]; } }) };
  };
}
const soon = () => Bun.sleep(5);

test("只拿到交代单，只有搜索一个工具", async () => {
  const { brain, asks } = fakeBrain();
  const job = start(brain)("查洛杉矶今天的天气");
  await soon();
  expect(asks.length).toBe(1);
  expect(asks[0].context.messages.map((m: any) => m.content)).toEqual(["查洛杉矶今天的天气"]);
  expect(asks[0].context.tools ?? []).toEqual([]);
  const body = await asks[0].options.onPayload({ model: "m", tools: [{ type: "function", name: "不该有" }] });
  expect(body.tools).toEqual([{ type: "web_search" }]);
  asks[0].reply("晴，12 度。来源 https://weather.gov");
  await soon();
  expect(job.got.done).toEqual([true, "晴，12 度。来源 https://weather.gov"]);
});

test("叫停马上断开，之后来的结果不算", async () => {
  const { brain, asks } = fakeBrain();
  const job = start(brain)("查新闻");
  await soon();
  expect(await job.stop()).toBe(0);
  expect(asks[0].options.signal.aborted).toBe(true);
  await soon();
  expect(job.got.done).toBeUndefined();
});

test("出错和空答案都照实说没查成", async () => {
  const { brain, asks } = fakeBrain();
  const run = start(brain);
  const [a, b] = [run("一"), run("二")];
  await soon();
  asks[0].fail("连不上");
  asks[1].reply("  ");
  await soon();
  expect(a.got.done?.[0]).toBe(false);
  expect(a.got.done?.[1]).toContain("连不上");
  expect(b.got.done?.[0]).toBe(false);
});

test("同时最多查两件，第三件排队；排队时叫停就不会开始", async () => {
  const { brain, asks } = fakeBrain();
  const run = start(brain);
  const jobs = [run("一"), run("二"), run("三"), run("四")];
  await soon();
  expect(asks.length).toBe(2);
  expect(jobs[2].got.progress.at(-1)).toContain("排队");
  await jobs[2].stop();
  asks[0].reply("好了");
  await soon();
  expect(asks.map(ask => ask.context.messages[0].content)).toEqual(["一", "二", "四"]);
});
