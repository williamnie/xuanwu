import { expect, test } from "bun:test";
import { apply, type Item, mailsOf, recentFrom, rounds, sizeOfSaid, tighten, whole } from "./projection.ts";

const zh = (tokens: number) => "核对发布结果".repeat(Math.ceil(tokens / 5));
const letter = (id: number, text = "看一下"): Item => ({ id: `l${id}`, message: { role: "custom", customType: "letter", content: [{ type: "text", text: `来信 #${id}｜${text}` }], display: true, details: { mails: [id] }, timestamp: 0 } });
const asks = (id: string, ...names: string[]): Item => ({ id, message: { role: "assistant", content: names.map((name, i) => ({ type: "toolCall", id: `${id}-${i}`, name, arguments: {} })), stopReason: "toolUse", timestamp: 0 } as never });
const says = (id: string, text: string): Item => ({ id, message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 0 } as never });
const result = (call: string, name: string, text: string): Item => ({ id: `r${call}`, message: { role: "toolResult", toolCallId: call, toolName: name, content: [{ type: "text", text }], isError: false, timestamp: 0 } });
const total = (items: Item[]) => items.reduce((sum, item) => sum + sizeOfSaid(item.message), 0);
const textOf = (items: Item[]) => JSON.stringify(items.map(item => item.message));
/** 每个结果前面都有叫它的那一步，每一步叫的都有结果。 */
function paired(items: Item[]) {
  const asked = new Set<string>(), got = new Set<string>();
  for (const { message } of items) {
    if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") asked.add(part.id);
    if (message.role === "toolResult") { expect(asked.has(message.toolCallId)).toBe(true); got.add(message.toolCallId); }
  }
  expect([...asked].sort()).toEqual([...got].sort());
}
const round = (id: number, size: number) => [letter(id), asks(`a${id}`, "look_code", "look_code"), result(`a${id}-0`, "look_code", zh(size / 2)), result(`a${id}-1`, "look_code", zh(size / 2)), says(`s${id}`, "看完了")];

test("R36 最近原文整轮整轮留，不超过上限，不从一轮中间切", () => {
  const items = [1, 2, 3, 4].flatMap(id => round(id, 1_500));
  expect(rounds(items).map(one => one.length)).toEqual([5, 5, 5, 5]);
  const at = recentFrom(items, items.length, 4_000, {});
  expect(items[at].id).toBe("l3");
  expect(total(items.slice(at))).toBeLessThanOrEqual(4_000);
  // 正好放得下和差一点，差的就是一轮。
  const two = total(items.slice(at));
  expect(items[recentFrom(items, items.length, two, {})].id).toBe("l3");
  expect(items[recentFrom(items, items.length, two - 1, {})].id).toBe("l4");
});

test("R40 放不下就丢最早的整轮，换成前情，工具和结果始终成对", () => {
  const items = [...[1, 2, 3, 4, 5].flatMap(id => round(id, 3_000)), letter(6, "现在这件")];
  const trim = tighten(items, whole(), { turnFrom: 25, hard: 9_000, soft: 8_000 }, () => "【之前的对话】摘要");
  const shown = apply(items, trim);
  expect(total(shown)).toBeLessThanOrEqual(9_000);
  expect(shown[0].message).toMatchObject({ customType: "memo", content: "【之前的对话】摘要" });
  expect(shown.at(-1)!.id).toBe("l6");
  expect(shown.some(item => item.id === "l1")).toBe(false);
  paired(shown);
  // 同样的输入每次摆出来一模一样，原来的条目一个没动。
  expect(textOf(apply(items, trim))).toBe(textOf(shown));
  expect(items).toHaveLength(26);
});

test("R40 这一回合自己太长：先收早先的步骤，写明做过哪些，最新的结果和来信都在", () => {
  const items = [letter(1, "都查一遍"), ...[1, 2, 3, 4, 5, 6].flatMap(n => [asks(`a${n}`, "look_code"), result(`a${n}-0`, "look_code", zh(2_000))])];
  const trim = tighten(items, whole(), { turnFrom: 0, hard: 5_000, soft: 4_000 }, () => "前情");
  const shown = apply(items, trim);
  expect(total(shown)).toBeLessThanOrEqual(5_000);
  paired(shown);
  expect(shown[0].id).toBe("l1");
  expect(shown.at(-1)!.id).toBe("ra6-0");
  expect(textOf(shown)).toContain("不要重做");
  expect(textOf(shown)).toMatch(/look_code \d 次/);
});

test("R40 单条结果特别长：留头尾，写明没看全和去哪读", () => {
  const items = [letter(1, "看日志"), asks("a1", "read_log"), result("a1-0", "read_log", `开头标记${zh(30_000)}结尾标记`)];
  const shown = apply(items, tighten(items, whole(), { turnFrom: 0, hard: 6_000, soft: 4_000 }, () => ""));
  expect(total(shown)).toBeLessThanOrEqual(6_000);
  paired(shown);
  for (const part of ["开头标记", "结尾标记", "没有放进来", "read_log", "分段读"]) expect(textOf(shown)).toContain(part);
});

test("R40 还在办的来信一个字都不截，图也不收：放不下就让外面知道放不下", () => {
  const long = letter(7, `${zh(5_000)}先别部署${zh(5_000)}`);
  (long.message as { content: unknown[] }).content.push({ type: "image", data: "x", mimeType: "image/png" });
  const items = [letter(6, "早的"), says("s", "好"), long, asks("a1", "read_log"), result("a1-0", "read_log", zh(9_000)), letter(8, zh(3_000))];
  const shown = apply(items, tighten(items, whole(), { turnFrom: 2, hard: 5_000, soft: 4_000 }, () => "前情"));
  expect(shown.find(item => item.id === "l7")).toBe(long);
  expect(shown.find(item => item.id === "l8")).toBe(items[5]);
  expect(shown.flatMap(mailsOf)).toEqual([7, 8]);
  expect(total(shown)).toBeGreaterThan(5_000);
});

test("R36 固定的说明和工具占得多，也尽量留一点前情和最近的话", () => {
  const items = [...[1, 2, 3].flatMap(id => round(id, 1_500)), letter(4, "现在这件")];
  const memo = ["【之前的对话】开头", ...Array.from({ length: 60 }, (_, i) => `第 ${i} 句 ${zh(60)}`)].join("\n");
  // 软目标已经是负的，硬上限还有地方。
  const roomy = apply(items, tighten(items, whole(), { turnFrom: 15, hard: 9_000, soft: -500 }, () => memo));
  expect(textOf(roomy)).toContain("【之前的对话】");
  expect(roomy.some(item => item.id === "l3")).toBe(true);
  const tight = apply(items, tighten(items, whole(), { turnFrom: 15, hard: 1_500, soft: -500 }, () => memo));
  expect(total(tight)).toBeLessThanOrEqual(1_500);
  expect(textOf(tight)).toContain("【之前的对话】");
  expect(textOf(tight)).toContain("第 59 句");
});
