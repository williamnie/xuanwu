import { expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { Calibration, contentSize, inputOf, limitsOf, sizeOf, verdictOf } from "./budget.ts";
import { countText, headOf } from "./tokens.ts";

const model = (contextWindow: number, maxTokens = 128_000) => ({ contextWindow, maxTokens });

test("R37 上限按窗口和预留算，窗口再大也封顶，说不清的不猜", () => {
  expect(limitsOf(model(272_000))).toEqual({ R: 16_384, H: 80_000, S: 64_000, target: 40_000 });
  expect(limitsOf(model(40_000))).toMatchObject({ R: 16_384, H: 23_616 });
  // 点名要的输出比预留多，就从输入里让出来。
  expect(limitsOf(model(100_000), 60_000)).toMatchObject({ R: 61_024, H: 38_976 });
  for (const odd of [model(16_384), model(0), model(NaN), model(Infinity), model(200_000, 0), model(undefined as never)]) expect(limitsOf(odd)).toBeUndefined();
  expect(limitsOf(model(200_000), 199_000)).toBeUndefined();
});

test("R37 S 和 H 的前一位、正好、后一位", () => {
  const limits = limitsOf(model(272_000))!;
  expect([63_999, 64_000, 64_001, 79_999, 80_000, 80_001].map(p => verdictOf(p, limits))).toEqual(["send", "prepare", "prepare", "prepare", "shrink", "shrink"]);
});

test("R37 回执里的缓存也占窗口，输出另算，没有回执不当成零", () => {
  const usage = { input: 56_811, cacheRead: 15_488, cacheWrite: 0, output: 123 };
  expect(inputOf(usage)).toBe(72_299);
  expect(inputOf(usage)! + usage.output).toBe(72_422);
  expect(inputOf(undefined)).toBeUndefined();
  expect(inputOf({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
});

test("R37 中英、路径、密文、生僻字都不低估。右边是 o200k_base 的实数", () => {
  const hex = "3f9a1c07e5b24d886a10fe39c7d2045b".repeat(4);
  // 数字来自离线分词，见 tokens.ts 的说明。
  for (const [text, least] of [
    ["主人问进度时，也应立即看到可信状态。", 12],
    ["The quick brown fox jumps over the lazy dog.", 10],
    ["龘靐齉爩鱻", 11],
    ["123456789", 3],
    [hex, 92],
  ] as const) expect(countText(text)).toBeGreaterThanOrEqual(least);
  // 同样长，中文比英文贵得多，字符数除以四会把中文少算一大半。
  const zh = "需要重新核对发布结果".repeat(50);
  expect(countText(zh)).toBeGreaterThan(zh.length / 4 * 2);
  expect(countText("")).toBe(0);
});

test("截开头不超上限，不切坏表情", () => {
  const cut = headOf("好😀".repeat(500), 100);
  expect(countText(cut)).toBeLessThanOrEqual(100);
  expect(cut.length).toBeGreaterThan(20);
  expect(Buffer.from(cut).toString()).toBe(cut);
});

test("R37 提示、工具、消息、图片各算一次，加起来就是总数", () => {
  const tool = { name: "look_code", description: "看代码", parameters: { type: "object", properties: {} } };
  const messages = [
    { role: "system", content: "你是助理", sections: { a: "一段说明" }, toolsAdded: [tool], timestamp: 0 },
    { role: "user", content: [{ type: "text", text: "看这张图" }, { type: "image", data: "x".repeat(90_000), mimeType: "image/png" }], timestamp: 0 },
    { role: "assistant", content: [{ type: "toolCall", id: "1", name: "look_code", arguments: { path: "/a" } }], timestamp: 0 },
    { role: "toolResult", toolCallId: "1", toolName: "look_code", content: [{ type: "text", text: "第一行" }], isError: false, timestamp: 0 },
  ] as unknown as Message[];
  const size = sizeOf(messages);
  expect(size.total).toBe(size.system + size.tools + size.messages);
  expect(size.tools).toBeGreaterThan(20);
  // 图片按定数算，不按 base64 的字数。
  expect(size.messages).toBeGreaterThan(4_000);
  expect(size.messages).toBeLessThan(5_000);
  expect(sizeOf([...messages, messages[3]]).total - size.total).toBe(sizeOf([messages[3]]).total);
  // 加密的思考看不到字数，也要算进去。
  expect(contentSize([{ type: "thinking", thinking: "", thinkingSignature: "x".repeat(4_000) }])).toBe(1_000);
});

test("R37 余量：样本不够按一成和两千取大，够了按低估最多的那几次", () => {
  const calibration = new Calibration();
  expect(calibration.margin("a", 5_000)).toBe(2_000);
  expect(calibration.margin("a", 60_000)).toBe(6_000);
  for (let i = 0; i < 4; i++) calibration.note("a", 60_000, 59_000);
  calibration.note("a", 60_000, undefined);
  expect(calibration.margin("a", 60_000)).toBe(6_000);
  calibration.note("a", 60_000, 63_500);
  expect(calibration.margin("a", 60_000)).toBe(3_500);
  expect(calibration.margin("b", 60_000)).toBe(6_000);
});
