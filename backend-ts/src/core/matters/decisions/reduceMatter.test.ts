import { expect, test } from "bun:test";
import { mengHao, mengHaoAt } from "../../exam/mengHao.ts";
import type { Decision, Evidence, Fact, Judgment, MatterSnapshot } from "../contracts.ts";
import { reduceMatter } from "./index.ts";

const sample = mengHao();
const { snapshot: initial, conversation, facts } = mengHaoAt(sample, Infinity);
const [request, response, approval, delivery, draft, notice, thanks] = facts;
if (request.kind !== "chat" || delivery.kind !== "delivery" || draft.kind !== "draft" || notice.kind !== "chat") {
  throw new Error("孟浩夹具的事件顺序变了");
}
const target = conversation.original;
function ref({ source, accountKey, kind, nativeId, revision }: Fact): Evidence {
  return { source, accountKey, kind, nativeId, revision };
}
function snapshot(input: Fact[], patch: Partial<MatterSnapshot> = {}): MatterSnapshot {
  return {
    ...initial, lastSeq: input.length,
    events: input.map((f, i) => ({ seq: i + 1, status: "pending", evidence: ref(f) })),
    ...patch,
  };
}
type Change = Judgment["changes"][number];
function change(proposal: Change["proposal"], ...proof: Fact[]): Change {
  return { request: ref(request), purpose: "告知 DEV 部署结果", proposal, evidence: proof.map(ref) };
}
function judge(input: Fact[], ...changes: Change[]): Judgment {
  return {
    choice: "attach", candidates: ["M1"], evidence: input.map(ref), changes, operations: [],
    reason: "已按原请求核对当事人和结果", next: { kind: "close", reason: "检查能否结束" },
  };
}
function run(input: Fact[], judgment: Judgment, state = snapshot(input)): Decision {
  const result = reduceMatter(state, input, judgment);
  if (result.status !== "ok") throw new Error(result.reason);
  return result.decision;
}
const promise = change("promise", response);
const respond = change("respond", response);
const deliver = change("deliver", delivery);
const notify = change("notify", notice);

test("R02 跨会话的收到只算回应，同一个承诺仍欠 P1，重放不改输入、不重复认领", () => {
  const prefix = mengHaoAt(sample, response.receivedAt);
  const j = judge(prefix.facts, promise, respond);
  const before = structuredClone(prefix);
  const d = run([...prefix.facts, request], j, prefix.snapshot);
  expect(prefix).toEqual(before);
  expect(d.obligations).toHaveLength(1);
  expect(d.obligations[0]).toMatchObject({
    progress: "responded", beneficiary: target, request: ref(request), dueAt: null,
    evidence: [ref(response)],
  });
  expect(d.canClose).toBe(false);
  expect(d.missing.join(" ")).toContain("交付");
  expect(run(prefix.facts, j, { ...prefix.snapshot, obligations: d.obligations })).toEqual(d);
});

test("R05 工程已验，连续拒稿、失败或待确认都还欠通知，重启保留交付证据", () => {
  for (const state of ["rejected", "failed", "prepared"] as const) {
    const input = [request, response, approval, delivery, { ...draft, state: "rejected" as const },
      { ...draft, state, nativeId: "d2" }];
    const j = judge(input, promise, respond, deliver, change("notify", input[5]));
    const d = run(input, j);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.obligations[0].evidence).toContainEqual(ref(delivery));
    expect(d.canClose).toBe(false);
    expect(d.missing.join(" ")).toContain(state === "prepared" ? "确认" : "草稿");
    const restored = snapshot(input, { obligations: structuredClone(d.obligations) });
    const again = run(input, judge(input), restored);
    expect(again.obligations).toEqual(d.obligations);
    expect(again.canClose).toBe(false);
  }
});

test("R05 主人确实通知后可结束，过早、错人或缺失原件不算通知", () => {
  for (const f of [response, { ...notice, recipientKey: "P2" }, { ...notice, accountKey: "other" },
    { ...notice, unavailable: "revoked" as const }, notice]) {
    const input = [request, delivery, f];
    const d = run(input, judge(input, change("promise"), change("notify", f), deliver));
    expect(d.canClose).toBe(f === notice);
    expect(d.obligations[0].progress).toBe(f === notice ? "notified" : "delivered");
  }
});

test("R05 略过要有当事人获知的依据，拒发一份草稿或仅有理由不够", () => {
  const input = [request, response, delivery, draft, thanks];
  for (const evidence of [[], [draft], [response], [thanks]]) {
    const j = judge(input, promise, respond, deliver, change("waive", ...evidence));
    j.reason = "对方已从别处获知并确认";
    const d = run(input, j);
    expect(d.canClose).toBe(evidence[0] === thanks);
    if (d.canClose) expect(d.obligations[0]).toMatchObject({ progress: "waived", conclusion: j.reason });
  }
});

test("R12 SEO #40 中断由 #41 补做，两个尝试同一责任，独立博客 #43 不借验收", () => {
  const first = { ...delivery, nativeId: "job40", attemptRef: "SEO:#40", state: "failed" as const };
  const retry = { ...delivery, nativeId: "job41", attemptRef: "SEO:#41" };
  const seo = [{ ...request, text: "发布 SEO 修复" }, first, retry];
  const s = snapshot(seo, { goal: "SEO 上线", intents: [
    { rev: 1, operation: "adopt", basis: ref(request), before: null, after: "SEO 上线", proposerKey: "P1" },
  ] });
  const d = run(seo, judge(seo, { ...change("promise"), purpose: "发布 SEO 修复" },
    { ...change("deliver", first, retry), purpose: "发布 SEO 修复" }), s);
  expect(d.basis.matterId).toBe("M1");
  expect(d.judgment.evidence).toEqual([ref(request), ref(first), ref(retry)]);
  expect(d.obligations).toHaveLength(1);
  expect(d.obligations[0].progress).toBe("delivered");
  const blog = { ...request, nativeId: "blog43", text: "单独发布博客" };
  const fresh = { ...judge([blog], { ...change("promise"), request: ref(blog), purpose: "发布博客" }),
    choice: "create" as const, candidates: [] };
  const other = run([blog], fresh, snapshot([blog], { matterId: "M2", goal: "发布博客" }));
  expect(other.basis.matterId).toBe("M2");
  expect(other.obligations[0].progress).toBe("pending");
  expect(other.obligations[0].id).not.toBe(d.obligations[0].id);
  expect(reduceMatter(snapshot([blog], { matterId: "M2" }), [...seo, blog],
    { ...fresh, changes: [...fresh.changes, { ...deliver, request: ref(blog) }] }).status).toBe("invalid");
  for (const choice of ["relate", "clarify"] as const) {
    const related = run(seo, { ...judge(seo, change("deliver", retry)), choice }, s);
    expect(related.obligations).toEqual([]);
    expect(related.canClose).toBe(false);
  }
});

test("R14 旧版迟到的成功和已通知记录都不能结新版；暂停不能被新证据解除", () => {
  const input = [request, response, delivery, notice];
  const j = judge(input, promise, respond, deliver, notify);
  const original = run(input, j);
  expect(original.canClose).toBe(true);
  const newer = snapshot(input, { rev: 2, obligations: original.obligations, intents: [
    { rev: 2, operation: "adopt", basis: ref(request), before: "A", after: "A+B", proposerKey: "owner-1" },
  ] });
  for (const state of [newer, { ...newer, obligations: [] }]) {
    const d = run(input, j, state);
    expect(d.basis.rev).toBe(2);
    expect(d.canClose).toBe(false);
    expect(d.missing.join(" ")).toContain("交付");
    expect(d.obligations[0].progress).toBe("responded");
  }
  expect(run(input, j, snapshot(input, { state: "paused" })).canClose).toBe(false);
});

test("R14 回执不明须对账，不能靠另一笔发送或错误对象的回执解除", () => {
  const receipt = { ...draft, kind: "receipt" as const, nativeId: "unknown", actionRef: "send1", state: "unknown" as const };
  for (const patch of [{ actionRef: "send2" }, { target: { ...target, recipientKey: "P2" } }, {}]) {
    const sent = { ...receipt, nativeId: "sent", state: "sent" as const, ...patch };
    const input = [request, delivery, sent, receipt];
    const d = run(input, judge(input, change("promise"), deliver, change("notify", sent)));
    expect(d.canClose).toBe(!Object.keys(patch).length);
    if (!d.canClose) expect(d.missing.join(" ")).toContain("对账");
  }
});

test("R14 乱序进度、重复回执不倒退，不跳过未读事件，保留原始提交水位", () => {
  const progress = { ...delivery, state: "pending" as const, nativeId: "running", occurredAt: delivery.occurredAt - 1 };
  const input = [request, approval, delivery, progress, notice, thanks];
  const s = snapshot(input);
  const j = judge([request, delivery, progress, notice], change("promise"), deliver, notify);
  const d = run([...input.reverse(), notice], j, { ...s, events: [...s.events].reverse() });
  expect(d.pendingSeqs).toEqual([2, 6]);
  expect(d.basis.decidedSeq).toBe(0);
  expect(d.canClose).toBe(false);
  expect(d.obligations[0].progress).toBe("notified");
  const all = judge(input, change("promise"), deliver, notify);
  expect(run(input, all, s).canClose).toBe(true);
});

test("R14 未核实版本和原件缺失保留待办；不存在的引用、分句和责任编号拒绝整份判断", () => {
  const input = [request, delivery, notice];
  const s = snapshot(input);
  const j = judge(input, change("promise"), deliver, notify);
  for (const partial of [[request, notice], [request, { ...delivery, servedVersion: "wrong" }, notice]]) {
    const d = run(partial, j, s);
    expect(d.pendingSeqs).toContain(2);
    expect(d.canClose).toBe(false);
  }
  for (const bad of [{ ...deliver, obligationId: "invented" }, change("notify", response),
    { ...deliver, request: { ...ref(request), segmentId: "made-up" } }]) {
    expect(reduceMatter(s, input, { ...j, changes: [bad] }).status).toBe("invalid");
  }
});

test("R12 冲突的目标、暂停意图和被替代的尝试不得结单", () => {
  const input = [request, delivery, notice];
  const j = judge(input, change("promise"), deliver, notify);
  const s = snapshot(input);
  expect(run(input, { ...j, candidates: ["M1", "M2"] }, s).canClose).toBe(false);
  expect(run(input, j, { ...s, intents: [
    { rev: 1, operation: "pause", proposerKey: "owner-1", before: "A", after: null, basis: ref(request) },
  ] }).canClose).toBe(false);
  const obsolete = s.events.map(e => e.seq === 2 ? { ...e, status: "superseded" as const } : e);
  expect(run(input, j, { ...s, events: obsolete }).canClose).toBe(false);
});

test("R02 同一句中的两个请求按分句留两项责任，重放时 id 和顺序稳定", () => {
  const split = { ...request, segments: [{ id: "a", text: "第一份" }, { id: "b", text: "第二份" }] };
  const changes = split.segments.map(s => ({ ...change("promise"), request: { ...ref(request), segmentId: s.id } }));
  const d = run([split], judge([split], ...changes));
  const ids = d.obligations.map(o => o.id);
  expect(new Set(ids).size).toBe(2);
  expect(ids).toEqual([...ids].sort());
  expect(run([split], judge([split], ...changes.reverse())).obligations).toEqual(d.obligations);
});

test("R05 重启只补新增通知，原验收和其他未决责任不丢失", () => {
  const before = [request, delivery, draft];
  const previous = run(before, judge(before, change("promise"), deliver));
  const original = previous.obligations[0];
  const input = [...before, notice];
  const state = snapshot(input, { obligations: previous.obligations, decidedSeq: 3 });
  state.events = state.events.map(e => e.seq <= 3 ? { ...e, status: "processed" } : e);
  const j = judge([notice], { ...notify, obligationId: original.id });
  const after = run(input, j, state);
  expect(after.canClose).toBe(true);
  expect(after.obligations[0].evidence).toEqual([ref(delivery), ref(notice)]);
  expect(run(input, j, { ...state, obligations: after.obligations })).toEqual(after);
  const other = { ...original, id: "second", deliverableKey: "second", deliverable: "另一项结果", evidence: [],
    progress: "pending" as const };
  const partial = run(input, j, { ...state, obligations: [original, other] });
  expect(partial.canClose).toBe(false);
  expect(partial.missing.join(" ")).toContain("另一项结果");
});

test("R12 同一尝试的终局冲突保留核实项，不能把两份执行历史缩成一条", () => {
  const failed = { ...delivery, nativeId: "failed", state: "failed" as const };
  const input = [request, failed, delivery, notice];
  const j = judge(input, change("promise"), change("deliver", failed, delivery), notify);
  const conflict = run(input, j);
  expect(conflict.canClose).toBe(false);
  expect(conflict.pendingSeqs).toEqual([2, 3]);
  const separate = run([request, { ...failed, attemptRef: "previous" }, delivery, notice], j);
  expect(separate.canClose).toBe(true);
  expect(separate.obligations[0].evidence).toEqual([ref(failed), ref(delivery), ref(notice)]);
});

test("R14 暂停后的第三方恢复提议、撤回和没有根据的扩大范围均不能结旧单", () => {
  const input = [request, response, delivery, notice, thanks];
  const j = judge(input, promise, respond, deliver, notify);
  const pause = { rev: 1, operation: "pause" as const, basis: ref(response), before: "A", after: null, proposerKey: "owner-1" };
  for (const intents of [
    [pause, { ...pause, operation: "resume" as const, basis: ref(thanks), proposerKey: "P1" }],
    [{ ...pause, operation: "withdraw" as const }],
    [{ ...pause, operation: "adopt" as const, rev: 2, after: "A+B" }],
  ]) {
    expect(run(input, j, snapshot(input, { intents })).canClose).toBe(false);
  }
  const suggestion = { ...pause, operation: "suggest" as const, after: "A+B", basis: ref(thanks), proposerKey: "P1" };
  expect(run(input, j, snapshot(input, { intents: [suggestion] })).basis.rev).toBe(1);
});

test("R14 新版已交付，旧版回执即使后到也还欠本版通知", () => {
  const sent = { ...draft, kind: "receipt" as const, nativeId: "old", state: "sent" as const, actionRef: "send1" };
  const input = [request, { ...delivery, rev: 2 }, sent];
  const d = run(input, judge(input, change("promise"), deliver, change("notify", sent)), snapshot(input, { rev: 2 }));
  expect(d.obligations[0].progress).toBe("delivered");
  expect(d.canClose).toBe(false);
});
