import { expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { fauxBrain } from "../faux.ts";
import { freshRun } from "./fresh.ts";
import { masker, type TraceEvent, watchSort } from "./trace.ts";

const event = (n: number, text: string): SourceEventLine => ({ type: "event", id: `native_${n}`, text, chat: { key: "g", label: "星河小组", type: "group" }, sender: { name: "王小明", key: "p1" },
  thread_key: "", is_self: false, url: null, reply_target: { chat: "group", conversationId: "g" }, truncated: false,
  occurred_at: new Date(Date.UTC(2026, 11, 30, 10, n * 5)).toISOString(), hints: { mentions_self: true, mention_keys: ["me"] } });
const use = (name: string, args: unknown) => say([call(name, args as never)], { stopReason: "toolUse" });
const wake = (id: number) => say(`[{"id":${id},"to":"wake","work":[${id}]}]`);
const pick = <T extends TraceEvent["type"]>(all: TraceEvent[], type: T) => all.filter((e): e is Extract<TraceEvent, { type: T }> => e.type === type);

/** 三次错法各不相同，再改对。第二封信另起一轮。 */
const scene = async () => {
  const helper = await fauxBrain([wake(1), wake(2)], "helper-dry");
  const main = await fauxBrain([
    use("save_todo", { id: "T9", known: "蓝鲸样片已经核对" }),
    use("save_todo", { title: 7, next: "蓝鲸样片", 蓝鲸样片: { a: 1 } }),
    use("no_such_tool", { query: "蓝鲸样片" }),
    use("update_matter", { sourceId: 1, operation: "track", reason: "王小明交代", goal: "核对蓝鲸样片" }),
    use("save_todo", { sourceId: 1, title: "核对蓝鲸样片", want: "样片正确", next: "do_now", next_step: "检查", known: "token=sk-abcdefghijklmnopqrstuvwx" }),
    use("look_history", { query: "蓝鲸样片" }),
    say(""), use("save_todo", { id: "T8", known: "蓝鲸样片已经核对" }), say(""), say(""), say(""), say("")], "main-dry");
  return { events: [event(1, "帮我核实蓝鲸样片的颜色"), event(2, "还有星河海报也帮我核对一下")], models: { main: main.brain, helper: helper.brain } };
};

test("每次调用都有回合、来信、原件位置和真实结果，参数错、没有的工具和改对的那次都在", async () => {
  const { events, models } = await scene(), all: TraceEvent[] = [], seen: number[] = [];
  const r = await freshRun(events, models, { trace: e => { all.push(e); }, progress: () => { seen.push(all.length); } });
  expect(all.map(e => e.seq)).toEqual(all.map((_, i) => i + 1));
  expect(seen.some(n => n > 0 && n < all.length)).toBe(true);
  expect(all.at(-1)).toMatchObject({ type: "end", ok: true });

  const calls = pick(all, "call");
  expect(calls).toHaveLength(r.tools.reduce((n, one) => n + one.n, 0));
  expect(new Set(calls.map(c => c.call)).size).toBe(calls.length);
  const [missing, invalid] = calls.filter(c => c.tool === "save_todo");
  expect(missing).toMatchObject({ turn: 1, n: expect.any(Number), mails: [1], sources: [{ e: 1, i: 1 }], status: "failed", args: { id: "T9" }, links: { todos: [9] } });
  expect(missing.text).toBe("没做：这件待办与当前来信没有核实过的关系");
  expect(missing.reason).toBe("source");
  expect(invalid).toMatchObject({ status: "failed", reason: "bad_arguments", retryOf: missing.call, args: { title: 7 } });
  expect(invalid.text).toContain("Validation failed for tool");
  expect(invalid.text).not.toContain("Received arguments");
  expect(invalid.text).toContain("next");
  expect(calls.find(c => c.tool === "no_such_tool")).toMatchObject({ status: "failed", reason: "unavailable", text: "Tool no_such_tool not found" });
  expect(calls.find(c => c.tool === "update_matter")!.text).toMatch(/matter:v1:[0-9a-f]{20,}/);
  expect(calls.find(c => c.tool === "update_matter")).toMatchObject({ status: "success", args: { sourceId: 1, operation: "track" }, links: { originals: [{ e: 1, i: 1 }] } });
  const made = calls.filter(c => c.tool === "save_todo")[2];
  expect(made).toMatchObject({ status: "success", args: { next: "do_now" }, links: { todos: [1] } });
  const second = calls.at(-1)!;
  expect(second).toMatchObject({ turn: 2, mails: [2], sources: [{ e: 2, i: 2 }], tool: "save_todo" });
  expect(second.retryOf).toBeUndefined();
  // 同一句话前后两次提交，看得出是同一句，但看不到写了什么。
  expect((second.args as { known: string }).known).toBe((missing.args as { known: string }).known);
  expect((second.args as { known: string }).known).toMatch(/^text#\d+\(8\)$/);

  const text = JSON.stringify(all);
  for (const secret of ["蓝鲸", "王小明", "星河", "native_", "sk-abc", "样片"]) expect(text).not.toContain(secret);
  const look = calls.find(c => c.tool === "look_history")!;
  if (look.status === "success") { expect(look.text).toBeUndefined(); expect(look.withheld).toBeGreaterThan(0); }
});

test("不开就和原来一样；开了也不改结果。回调坏了不影响回放，只记丢了几条", async () => {
  const one = await scene(), two = await scene(), three = await scene();
  const plain = await freshRun(one.events, one.models);
  const { trace, ...traced } = await freshRun(two.events, two.models, { trace: () => {} });
  const broken = await freshRun(three.events, three.models, { trace: () => { throw Error("磁盘满了"); } });
  expect("trace" in plain).toBe(false);
  expect(traced).toEqual(plain);
  expect(trace).toMatchObject({ dropped: 0 });
  expect(trace!.events).toBeGreaterThan(5);
  expect(broken.trace).toEqual({ events: trace!.events, dropped: trace!.events });
});

test("主脑和分拣出错都留下是哪几封、哪一类；中途停下也先写完再清理", async () => {
  const all: TraceEvent[] = [], events = [event(1, "帮我核实蓝鲸样片的颜色")];
  const helper = await fauxBrain([say("我想想蓝鲸样片"), say("", { stopReason: "error", errorMessage: '400 {"error":{"code":"context_length_exceeded","message":"蓝鲸样片"}}' })], "helper-dry");
  const main = await fauxBrain(Array.from({ length: 8 }, () => say("", { stopReason: "error", errorMessage: '503 {"type":"overloaded_error","message":"帮我核实蓝鲸样片的颜色"}' })), "main-dry");
  const extra = Array.from({ length: 8 }, (_, i) => event(i + 2, `第${i}件也请看一下`));
  await freshRun([...events, ...extra], { main: main.brain, helper: helper.brain }, { trace: e => { all.push(e); } }).then(() => { throw Error("应当停下"); }, () => {});
  const bad = pick(all, "sort").filter(e => !e.ok);
  expect(bad[0]).toMatchObject({ mails: [1], sources: [{ e: 1, i: 1 }], kind: "bad_json" });
  expect(bad.some(e => e.kind === "model" && e.text?.includes("context_length_exceeded"))).toBe(true);
  const errors = pick(all, "model_error");
  expect(errors.length).toBeGreaterThan(0);
  expect(errors[0]).toMatchObject({ turn: 1, kind: expect.any(String), text: expect.stringContaining("overloaded_error") });
  expect(errors[0].mails.length).toBeGreaterThan(0);
  expect(all.at(-1)).toMatchObject({ type: "end", ok: false });
  expect(JSON.stringify(all)).not.toContain("蓝鲸");
});

test("分拣超时只记一次，迟到的回答不再算；没答到的信标出来", async () => {
  const got: unknown[] = [], off = new AbortController();
  let answer!: (v: Map<number, { to: "wake"; why: string }>) => void;
  const late = watchSort(new Promise(yes => { answer = yes; }), off.signal, [3], one => got.push(one));
  off.abort();
  answer(new Map([[3, { to: "wake", why: "" }]]));
  await late;
  expect(got).toEqual([{ ok: false, kind: "timeout" }]);
  got.length = 0;
  await watchSort(Promise.resolve(new Map([[1, { to: "keep" as const, why: "" }]])), new AbortController().signal, [1, 2], one => got.push(one));
  expect(got).toEqual([{ ok: true, routes: [{ mail: 1, to: "keep", fallback: false }, { mail: 2, to: "wake", fallback: true }] }]);
});

test("遮盖保留程序自己的话和编号，去掉引号里的、人名、网址、路径和抄来的原话", () => {
  const m = masker({ keys: ["title"], words: ["do_now"] });
  m.person("王小明"); m.heard("请把星河项目的首页换成新的海报");
  const said = m.text('没做：T3 没改。王小明说“换海报”，E5 还没核实。见 https://a.example/x?y=1 和 /home/me/a.txt，星河项目的首页换成新的，"do_now" 可用');
  for (const keep of ["没做：T3 没改。", "E5 还没核实", "do_now", "可用"]) expect(said).toContain(keep);
  for (const gone of ["王小明", "换海报", "example", "/home", "星河", "首页"]) expect(said).not.toContain(gone);
  expect(m.args({ title: "T3", 随便: "do_now", when: "2026-12-30 10:00", ok: true, list: ["J2", "换海报"] })).toEqual(
    { title: "T3", unknown_key_1: "do_now", unknown_key_2: "2026-12-30 10:00", unknown_key_3: true, unknown_key_4: ["J2", expect.stringMatching(/^text#\d+\(3\)$/)] });
});
