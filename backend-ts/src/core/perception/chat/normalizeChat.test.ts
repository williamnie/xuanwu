import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../db.ts";
import { mengHao } from "../../exam/mengHao.ts";
import type { ChatFact, SourceBatch, SourceMessage, SourceOffset } from "../../matters/contracts.ts";
import { readSourceOffset, recordFacts } from "../../matters/store.ts";
import { normalizeChat } from "./normalizeChat.ts";

const at = (time: string) => Date.parse(`2027-03-${time}+08:00`);
const stream = { source: "fake-dws", accountKey: "owner-1", objectKey: "chat" };
const offset = (cursor: string | null, coveredThrough: number | null, gap: string | null = null): SourceOffset =>
  ({ ...stream, cursor, coveredThrough, gap });
const batch = (messages: readonly SourceMessage[], next: SourceOffset): SourceBatch => ({ v: 1, ...stream, messages, next });

const NOON = at("08T12:00:00");
/** 同事 P1 在 C1 对主人说的一句。 */
const said = (nativeId: string | null, change: Partial<SourceMessage> = {}): SourceMessage => ({
  nativeId, revision: "1", actorKey: "P1", chatKey: "C1", recipientKey: "owner-1", origin: "other", direction: "incoming",
  occurredAt: NOON, receivedAt: NOON + 1000, ref: `fake-dws:${nativeId}`, text: `原话 ${nativeId}`, visibility: "allowed", ...change,
});
/** 主人亲手在 C1 发给 P1 的一句。 */
const mine = (nativeId: string, change: Partial<SourceMessage> = {}) =>
  said(nativeId, { actorKey: "owner-1", recipientKey: "P1", origin: "owner", direction: "outgoing", ...change });

function read(messages: readonly SourceMessage[], next = offset("end", NOON), previous: SourceOffset | null = null) {
  const result = normalizeChat(batch(messages, next), previous);
  if (result.status !== "ok") throw new Error(result.reason);
  return result;
}
/** 先证明好的那份能过，免得什么都退回也算对。 */
function rejects(bad: SourceBatch, previous: SourceOffset | null = null) {
  expect(ids(read([said("m0"), said("m1"), said("m1")]).facts)).toEqual(["m0", "m1"]);
  expect(normalizeChat(bad, previous)).toEqual({ status: "invalid", reason: expect.any(String) });
}
const ids = (facts: readonly ChatFact[]) => facts.map(f => f.nativeId);

let home = "", db: Store;
function openStore() {
  home ||= mkdtempSync(join(tmpdir(), "normalize-chat-"));
  db = new Store(join(home, "xuanwu.db"));
}
/** 按 S1-I 的用法落进临时库：读已存进度，整理，再连同下一游标一起存。 */
function receive(messages: readonly SourceMessage[], next: SourceOffset) {
  const previous = readSourceOffset(db, stream);
  const result = read(messages, next, previous);
  recordFacts(db, result.facts, { offset: { previous, next: result.next } });
  return result;
}
const stored = () => db.all("select native_id from source_events order by occurred_at,native_id").map(r => r.native_id);
afterEach(() => {
  if (home) { db.close(); rmSync(home, { recursive: true, force: true }); home = ""; }
});

test("R16 五天没人来信、没有旧待办，主人先说“明早发你”也认得出是本人对谁说的", () => {
  const message = mine("m1", { text: "明早发你", occurredAt: at("08T21:30:00"), receivedAt: at("08T21:30:02") });
  const next = offset("m1", at("08T21:30:00"));
  for (const previous of [offset("m0", at("03T09:00:00")), null]) {
    expect(normalizeChat(batch([message], next), previous)).toEqual({ status: "ok", next, facts: [{
      v: 1, source: "fake-dws", accountKey: "owner-1", kind: "chat", nativeId: "m1", revision: "1",
      actorKey: "owner-1", chatKey: "C1", recipientKey: "P1", origin: "owner", direction: "outgoing",
      occurredAt: at("08T21:30:00"), receivedAt: at("08T21:30:02"), ref: "fake-dws:m1", text: "明早发你",
    }] });
  }
});

test("R16 改期、兑现和同事自己的承诺各是一条，保留是谁对谁说的", () => {
  const { facts } = read([
    mine("m1", { text: "明早发你" }),
    mine("m2", { text: "改到下午", occurredAt: NOON + 1 }),
    said("m3", { text: "我明天给你", occurredAt: NOON + 2 }),
    mine("m4", { text: "发你了", occurredAt: NOON + 3 }),
  ]);
  expect(facts.map(f => [f.actorKey, f.recipientKey, f.text])).toEqual([
    ["owner-1", "P1", "明早发你"], ["owner-1", "P1", "改到下午"], ["P1", "owner-1", "我明天给你"], ["owner-1", "P1", "发你了"],
  ]);
});

test("R02 孟浩回放：重复的请求只留一条，主人在另一个聊天的回应保留原话和原聊天", () => {
  const { chat, a, m } = mengHao();
  const result = normalizeChat(chat, null);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(result.facts.map(f => [f.nativeId, f.chatKey, f.origin, f.recipientKey, f.text])).toEqual([
    ["e1", "C1", "other", "owner-1", `麻烦把 A 分支的 ${a} 发到 DEV`],
    ["e2", "C2", "owner", "P1", "收到，晚点给你"],
    ["e3", "C2", "owner", "P1", `A 已部署到 DEV，版本是 ${m}`],
    ["e4", "C2", "other", "owner-1", "谢谢"],
  ]);
  expect(result.next.cursor).toBe("e4");
});

test("同一句话由主人亲发、玄武代发、同事和同名的人说出来，按渠道记的身份分开", () => {
  const text = "已经发了";
  const { facts } = read([
    mine("m1", { text }), mine("m2", { text, origin: "delegated" }), said("m3", { text }), said("m4", { text, actorKey: "P2" }),
  ]);
  expect(facts.map(f => [f.nativeId, f.origin, f.direction, f.actorKey])).toEqual([
    ["m1", "owner", "outgoing", "owner-1"], ["m2", "delegated", "outgoing", "owner-1"],
    ["m3", "other", "incoming", "P1"], ["m4", "other", "incoming", "P2"],
  ]);
});

test("连发的几句不合并，分句编号、引用、修订和撤回标记都能逐条回查", () => {
  const replyTo = { source: "fake-dws", accountKey: "owner-1", kind: "chat" as const, nativeId: "m0", revision: "1", segmentId: "s2" };
  const segments = [{ id: "s1", text: "先发 A" }, { id: "s2", text: "B 晚点" }];
  const { facts } = read([
    mine("m1", { text: "收到" }), mine("m2", { text: "先发 A\nB 晚点", segments, replyTo }),
    mine("m2", { revision: "2", text: "先发 A" }), mine("m3", { text: "", unavailable: "deleted" }),
  ]);
  expect(facts.map(f => [f.nativeId, f.revision, f.ref, f.text])).toEqual([
    ["m1", "1", "fake-dws:m1", "收到"], ["m2", "1", "fake-dws:m2", "先发 A\nB 晚点"],
    ["m2", "2", "fake-dws:m2", "先发 A"], ["m3", "1", "fake-dws:m3", ""],
  ]);
  expect(facts[1]).toMatchObject({ segments, replyTo });
  expect(facts[3]!.unavailable).toBe("deleted");
  for (const key of ["segments", "replyTo", "unavailable"]) expect(facts[0]).not.toHaveProperty(key);
});

test("R14 私聊、群订阅和补采各送来一次，只留先到的那份，也不改动输入", () => {
  const input = batch([said("m1"), said("m1", { receivedAt: NOON + 5000 }), said("m1", { receivedAt: NOON + 9000 })], offset("m1", NOON));
  const before = structuredClone(input);
  const result = normalizeChat(input, null);
  expect(result).toMatchObject({ status: "ok", facts: [{ nativeId: "m1", receivedAt: NOON + 1000 }] });
  expect(normalizeChat(input, null)).toEqual(result);
  expect(input).toEqual(before);
});

test.each<[string, Partial<SourceMessage>]>([
  ["发言人", { actorKey: "P2" }], ["聊天", { chatKey: "C2" }], ["收件人", { recipientKey: null }], ["原件引用", { ref: "fake-dws:another" }],
  ["来源身份", { origin: "agent" }], ["方向", { origin: "owner", direction: "outgoing" }],
])("R14 同一编号同一修订的两份%s对不上，整批退回", (_, change) => {
  rejects(batch([said("m0"), said("m1"), said("m1", change)], offset("m1", NOON)));
  rejects(batch([said("m0"), said("m1"), said("m1", { ...change, visibility: "excluded" })], offset("m1", NOON)));
});

test("到达顺序怎么乱，都按发生时间、编号、修订的 UTF-16 序排出同一结果", () => {
  const messages = [
    said("\uffff"), said("😀"), said("b", { revision: "9" }), said("b", { revision: "10" }), said("a"), said("z", { occurredAt: NOON - 1 }),
  ];
  const expected = [["z", "1"], ["a", "1"], ["b", "10"], ["b", "9"], ["😀", "1"], ["\uffff", "1"]];
  for (let turn = 0; turn < messages.length; turn++) {
    const { facts } = read([...messages.slice(turn), ...messages.slice(0, turn)]);
    expect(facts.map(f => [f.nativeId, f.revision])).toEqual(expected);
  }
});

test("排除、静音、仅上下文的消息不输出、不入库，也不留下内容或缺口", () => {
  openStore();
  const hidden = (["excluded", "muted", "context"] as const).flatMap((visibility, i) => [
    mine(`h${i}`, { visibility, text: "机密内容", chatKey: "SECRET" }),
    said(null, { visibility, text: "机密内容", chatKey: "SECRET" }),
  ]);
  const result = receive([...hidden, said("m1")], offset("m1", NOON));
  expect(ids(result.facts)).toEqual(["m1"]);
  expect(result.facts[0]).not.toHaveProperty("visibility");
  expect(result.next).toEqual(offset("m1", NOON));
  expect(JSON.stringify([result, db.all("select * from source_events")])).not.toMatch(/机密内容|SECRET|h\d/);
  expect(stored()).toEqual(["m1"]);
});

test("同一条消息只要有一份被排除，不论先后都不输出", () => {
  for (const visibility of ["excluded", "muted", "context"] as const) {
    const copies = [said("m1"), said("m1", { visibility })];
    expect(read(copies).facts).toEqual([]);
    expect(read(copies.reverse()).facts).toEqual([]);
  }
});

test("R19 缺一页时游标停在原处，补齐后再推进，重连重叠和重启重放只记一次", () => {
  openStore();
  receive([said("m1")], offset("p1", NOON));
  const broken = receive([mine("m4", { occurredAt: NOON + 4 })], offset("p4", NOON + 4, "缺一页"));
  expect(broken.next).toEqual(offset("p1", NOON, "缺一页"));
  expect(stored()).toEqual(["m1", "m4"]);

  // 缺口还在时又推来断线前的那一批，不能当成已经补齐。
  expect(receive([said("m1")], offset("p1", NOON)).next).toEqual(offset("p1", NOON, "缺一页"));

  // 两天后从 p1 起重读，重叠的照收，漏掉的两条补进来。
  const later = NOON + 2 * 86_400_000;
  const page = [said("m1"), said("m2", { occurredAt: NOON + 2, receivedAt: later }), mine("m3", { occurredAt: NOON + 3, receivedAt: later }),
    mine("m4", { occurredAt: NOON + 4, receivedAt: later })];
  for (let pass = 0; pass < 2; pass++) {
    expect(receive(page, offset("p4", NOON + 4)).next).toEqual(offset("p4", NOON + 4));
    expect(stored()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(db.all("select cursor,gap from source_offsets")).toEqual([{ cursor: "p4", gap: null }]);
    db.close();
    openStore();
  }
});

test("R19 首次读取就缺页，不留下已确认的位置", () => {
  const result = read([said("m9")], offset("p9", NOON, "断线"));
  expect(ids(result.facts)).toEqual(["m9"]);
  expect(result.next).toEqual(offset(null, null, "断线"));
});

test("没有稳定编号的消息留缺口待核实，其余照常输出，游标不越过它", () => {
  for (const nativeId of [null, "", "  "]) {
    const previous = offset("p1", NOON - 1);
    const { facts, next } = read([said("m1"), said(nativeId, { text: "没编号" })], offset("p2", NOON), previous);
    expect(ids(facts)).toEqual(["m1"]);
    expect(next).toEqual(offset("p1", NOON - 1, expect.stringContaining("编号") as unknown as string));
    expect(next.gap).not.toContain("没编号");
  }
  const both = read([said(null)], offset("p2", NOON, "缺一页")).next.gap;
  expect(both).toContain("缺一页");
  expect(both).toContain("编号");
});

test("R14 迟到的旧批次照样交出消息，但进度不倒退", () => {
  const previous = offset("p5", NOON + 5);
  const { facts, next } = read([said("m1")], offset("p1", NOON), previous);
  expect(ids(facts)).toEqual(["m1"]);
  expect(next).toEqual(previous);
});

test("来源说不清覆盖到哪里，不能把已确认的位置抹掉", () => {
  const { next } = read([said("m1")], offset("p6", null), offset("p5", NOON));
  expect(next).toMatchObject({ cursor: "p5", coveredThrough: NOON, gap: expect.any(String) });
  // 从来不报覆盖范围的来源，仍按它给的游标往前走。
  expect(read([said("m1")], offset("p6", null), offset("p5", null)).next).toEqual(offset("p6", null));
});

test.each<[string, SourceBatch, SourceOffset | null]>([
  ["坏版本", { ...batch([said("m1")], offset("p1", NOON)), v: 2 as 1 }, null],
  ["缺账号", { ...batch([said("m1")], { ...offset("p1", NOON), accountKey: "" }), accountKey: "" }, null],
  ["下一游标是别的账号", batch([said("m1")], { ...offset("p1", NOON), accountKey: "owner-2" }), null],
  ["下一游标是别的对象", batch([said("m1")], { ...offset("p1", NOON), objectKey: "group" }), null],
  ["已存进度是别的来源", batch([said("m1")], offset("p1", NOON)), { ...offset("p0", 1), source: "feishu" }],
  ["覆盖时间不是数", batch([said("m1")], offset("p1", NaN)), null],
])("%s，整批退回，不给下一游标", (_, input, previous) => {
  rejects(input, previous);
});

test.each<[string, Partial<SourceMessage>]>([
  ["没有发言人", { actorKey: " " }], ["没有聊天", { chatKey: "" }], ["没有修订", { revision: "" }], ["没有原件引用", { ref: "" }],
  ["收件人是空白", { recipientKey: " " }], ["时间不对", { occurredAt: NaN }],
  ["不认识的可见性", { visibility: "public" as "allowed" }], ["不认识的来源身份", { origin: "boss" as "owner" }],
  ["主人的话成了收到的", { origin: "owner" }], ["代发的话成了收到的", { origin: "delegated" }], ["同事的话成了发出的", { direction: "outgoing" }],
  ["分句编号重复", { segments: [{ id: "s1", text: "a" }, { id: "s1", text: "b" }] }], ["分句没有编号", { segments: [{ id: "", text: "a" }] }],
  ["引用没有编号", { replyTo: { source: "fake-dws", accountKey: "owner-1", kind: "chat", nativeId: "", revision: "1" } }],
])("%s，整批退回", (_, change) => {
  rejects(batch([said("m0"), said("m1", change)], offset("p1", NOON)));
});

test("排除来源的坏字段不读，也不连累别的聊天", () => {
  const bad = said("x", { visibility: "excluded", actorKey: "", occurredAt: NaN });
  expect(ids(read([bad, { ...bad, actorKey: "P2" }, said("m1")]).facts)).toEqual(["m1"]);
});

test.each<[string, number | null, number]>([
  ["覆盖时间相同", NOON, NOON + 4], ["从来没报过覆盖时间", null, NOON + 4],
])("R19 %s：缺页后重放更早的一页，不清缺口也不回退，真正补齐后接着读", (_, covered, filled) => {
  openStore();
  const p0 = [said("m0")], p1 = [said("m1")];
  receive(p0, offset("p0", covered));
  expect(receive(p1, offset("p1", covered)).next).toEqual(offset("p1", covered));
  const held = offset("p1", covered, "缺一页");
  expect(receive([mine("m4", { occurredAt: NOON + 4 })], offset("p4", covered, "缺一页")).next).toEqual(held);

  // 旧页照样交出消息。里面第一次见到的也不能丢。
  for (const page of [p0, [...p0, said("m0b")], p1]) {
    const { facts, next } = receive(page, offset(page === p1 ? "p1" : "p0", covered));
    expect(ids(facts)).toEqual(page.map(m => m.nativeId!));
    expect(next).toEqual(held);
  }
  expect(stored()).toEqual(["m0", "m0b", "m1", "m4"]);
  db.close();
  openStore();
  expect(readSourceOffset(db, stream)).toEqual(held);

  // 从 p1 起重读。覆盖没有往前，与旧页重放分不开，先收下消息，不宣布补齐。
  const page = [said("m1"), said("m2", { occurredAt: NOON + 2 }), mine("m3", { occurredAt: NOON + 3 }), mine("m4", { occurredAt: NOON + 4 })];
  expect(receive(page, offset("p4", covered)).next).toEqual(held);
  // 来源确认连续覆盖到了更后面，才算补齐，之后照常续读。
  expect(receive(page, offset("p4", filled)).next).toEqual(offset("p4", filled));
  const last = receive([mine("m4", { occurredAt: NOON + 4 }), said("m5", { occurredAt: NOON + 5 })], offset("p5", NOON + 5));
  expect(last.next).toEqual(offset("p5", NOON + 5));
  expect(stored()).toEqual(["m0", "m0b", "m1", "m2", "m3", "m4", "m5"]);
});

test("首次读取就缺页，没有覆盖依据的下一批也不能宣布补齐", () => {
  const previous = offset(null, null, "断线");
  expect(read([said("m1")], offset("p1", null), previous).next).toEqual(previous);
  expect(read([said("m1")], offset("p1", NOON), previous).next).toEqual(offset("p1", NOON));
});

// 插件送来的东西不受编译期类型约束，下面故意绕过类型。
/** 真正的空位，不是 undefined。every 和 map 会直接跳过，转成 JSON 又变成 null。 */
const holes = (length: number, filled: Record<number, { id: string; text: string }> = {}) => Object.assign(new Array(length), filled);
const good = batch([said("m1")], offset("p1", NOON));
const saved = offset("p0", 1);
const without = (value: object, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
test.each<[string, unknown, unknown]>([
  ["批次是空的", null, null], ["批次不是对象", "p1", null],
  ["消息列表是空的", { ...good, messages: null }, saved], ["消息列表不是数组", { ...good, messages: { length: 0 } }, saved],
  ["消息是空的", { ...good, messages: [said("m0"), null] }, saved], ["消息列表有空位", { ...good, messages: holes(1) }, saved], ["消息不是对象", { ...good, messages: ["m1"] }, saved],
  ["没有下一游标", { ...good, next: null }, saved], ["漏了下一游标", without(good, "next"), saved],
  ["下一游标是数字", { ...good, next: { ...good.next, cursor: 7 } }, saved], ["下一游标漏了位置", { ...good, next: without(good.next, "cursor") }, saved],
  ["下一缺口不是文字", { ...good, next: { ...good.next, gap: true } }, saved], ["漏了下一缺口", { ...good, next: without(good.next, "gap") }, saved],
  ["漏了覆盖时间", { ...good, next: without(good.next, "coveredThrough") }, saved],
  ["已存进度没给", good, undefined], ["已存进度不是对象", good, "p0"],
  ["已存游标是数字", good, { ...saved, cursor: 7 }], ["已存缺口不是文字", good, { ...saved, gap: 0 }],
  ["已存覆盖时间不是数", good, { ...saved, coveredThrough: "1" }],
])("运行时坏批次：%s，退回但不抛错", (_, input, previous) => {
  expect(normalizeChat(good, saved).status).toBe("ok");
  expect(normalizeChat(input as SourceBatch, previous as SourceOffset)).toEqual({ status: "invalid", reason: expect.any(String) });
});

const quote = { source: "fake-dws", accountKey: "owner-1", kind: "chat", nativeId: "m0", revision: "1" };
test.each<[string, object]>([
  ["正文不是文字", { ...said("m1"), text: 1 }], ["正文是空值", { ...said("m1"), text: null }], ["漏了正文", without(said("m1"), "text")],
  ["编号是数字", { ...said("m1"), nativeId: 7 }], ["修订是大整数", { ...said("m1"), revision: 1n }], ["人物是数字", { ...said("m1"), actorKey: 7 }],
  ["漏了收件人", without(said("m1"), "recipientKey")], ["可见性是数组", { ...said("m1"), visibility: ["allowed"] }],
  ["来源身份是数组", { ...said("m1"), origin: ["other"] }], ["不认识的失效原因", { ...said("m1"), unavailable: "gone" }],
  ["分句列表是空值", { ...said("m1"), segments: null }], ["分句列表不是数组", { ...said("m1"), segments: "s1" }],
  ["分句是空的", { ...said("m1"), segments: [{ id: "s1", text: "a" }, null] }], ["分句漏了正文", { ...said("m1"), segments: [{ id: "s1" }] }],
  ["分句只有空位", { ...said("m1"), segments: holes(1) }], ["分句开头有空位", { ...said("m1"), segments: holes(2, { 1: { id: "s1", text: "a" } }) }],
  ["分句中间有空位", { ...said("m1"), segments: holes(3, { 0: { id: "s1", text: "a" }, 2: { id: "s2", text: "b" } }) }],
  ["分句末尾有空位", { ...said("m1"), segments: holes(2, { 0: { id: "s1", text: "a" } }) }],
  ["引用是空值", { ...said("m1"), replyTo: null }], ["引用的种类不认识", { ...said("m1"), replyTo: { ...quote, kind: "mail" } }],
  ["引用的分句编号空白", { ...said("m1"), replyTo: { ...quote, segmentId: " " } }],
])("运行时坏消息：%s，不论先后整批退回，不抛错", (_, bad) => {
  expect(ids(read([said("m0"), said("m1", { replyTo: { ...quote, kind: "chat", segmentId: "s1" } })]).facts)).toEqual(["m0", "m1"]);
  for (const messages of [[said("m1"), bad], [bad, said("m1")]] as SourceMessage[][]) {
    expect(normalizeChat(batch(messages, offset("p1", NOON)), saved)).toEqual({ status: "invalid", reason: expect.any(String) });
  }
});

test("不输出的消息坏成什么样都不抛错、不留缺口；漏了编号的照旧留缺口", () => {
  const hidden = ["excluded", "muted", "context"].flatMap(visibility => [
    { visibility }, { visibility, nativeId: 1n, revision: 1n }, { visibility, nativeId: "x", revision: 1n, text: null, segments: [null] },
    { ...said("y"), visibility, actorKey: 1n, replyTo: null }, { ...said("z"), visibility, segments: holes(1) },
  ]) as unknown as SourceMessage[];
  const clean = read([...hidden, said("m1")], offset("p1", NOON), saved);
  expect(ids(clean.facts)).toEqual(["m1"]);
  expect(clean.next).toEqual(offset("p1", NOON));

  const held = read([without(said("m2"), "nativeId") as SourceMessage, said("m1")], offset("p1", NOON), saved);
  expect(ids(held.facts)).toEqual(["m1"]);
  expect(held.next).toMatchObject({ cursor: "p0", coveredThrough: 1, gap: expect.stringContaining("编号") });
});
