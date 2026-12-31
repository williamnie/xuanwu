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
  expect(conflict.pendingSeqs).toEqual([2, 3, 4]); // 冲突解除前，通知也要等验收。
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

const lateResponse = { ...notice, nativeId: "ack", text: "收到，晚点给你", occurredAt: notice.occurredAt + 1 };
const ack = change("respond", lateResponse);

test("R05 正式通知撤回、失权、缺原件或被替代，不得把验收后的普通回应升成通知", () => {
  const input = [request, delivery, notice, lateResponse];
  const original = run(input, judge(input, change("promise"), deliver, ack, notify));
  expect(original.canClose).toBe(true);
  const state = snapshot(input, { obligations: structuredClone(original.obligations), decidedSeq: 4 });
  state.events = state.events.map(e => ({ ...e, status: "processed" }));
  expect(run(input, judge([]), state).canClose).toBe(true);
  for (const mode of ["deleted", "revoked", "missing", "superseded", "absent"] as const) {
    const next = structuredClone(state);
    let current = input;
    if (mode === "superseded") next.events[2].status = "superseded";
    else if (mode === "absent") current = input.filter(f => f !== notice);
    else current = [request, delivery, { ...notice, unavailable: mode }, lateResponse];
    const d = run(current, judge([]), next);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.canClose).toBe(false);
    expect(d.missing.join(" ")).toContain("通知");
    expect(run(current, judge([]), { ...next, obligations: d.obligations }).canClose).toBe(false);
  }
});

test("R05 旧快照里混合的发言缺少用途，不按顺序或时间猜哪条是通知", () => {
  const input = [request, delivery, notice, lateResponse];
  const d = run(input, judge(input, deliver, notify, ack));
  const old = { ...d.obligations[0], evidence: [ref(delivery), ref(notice), ref(lateResponse)] };
  delete old.conclusion;
  const s = snapshot(input, { obligations: [old] });
  s.events[2].status = "superseded";
  expect(run(input, judge(input), s).canClose).toBe(false);
});

test("R14 通知先到，迟到的验收按发生时间复核，重启只补验收也能消掉待核事件", () => {
  const sent = { ...draft, kind: "receipt" as const, nativeId: "sent", actionRef: "send1",
    state: "sent" as const, occurredAt: notice.occurredAt, receivedAt: notice.receivedAt };
  for (const message of [notice, sent]) {
    const first = [request, lateResponse, message];
    const j = judge(first, change("promise"), ack, change("notify", message));
    const waiting = run(first, j);
    expect(waiting.canClose).toBe(false);
    expect(waiting.pendingSeqs).toEqual([3]);
    expect(waiting.obligations[0].progress).toBe("responded");
    expect(waiting.obligations[0].evidence).toContainEqual(ref(message));
    expect(run(first, j, snapshot(first, { obligations: waiting.obligations }))).toEqual(waiting);

    const delayed = { ...delivery, receivedAt: message.receivedAt + 1000 };
    const input = [...first, delayed];
    const state = snapshot(input, { obligations: structuredClone(waiting.obligations), decidedSeq: 2 });
    state.events = state.events.map(e => e.seq <= 2 ? { ...e, status: "processed" } : e);
    const verify = judge([delayed], deliver);
    const d = run(input, verify, state);
    expect(d.canClose).toBe(true);
    expect(d.pendingSeqs).toEqual([]);
    expect(d.obligations).toHaveLength(1);
    expect(d.obligations[0].progress).toBe("notified");
    expect(d.obligations[0].evidence.filter(e => e.nativeId === message.nativeId)).toHaveLength(1);
    expect(run([...input, message, delayed], verify, { ...state, obligations: d.obligations })).toEqual(d);
  }
});

test("R14 待核通知过早、失效或跨版都不能抵销，另有更晚的普通回应也不行", () => {
  const first = [request, notice, lateResponse];
  const waiting = run(first, judge(first, change("promise"), notify, ack));
  for (const mode of ["early", "superseded", "revoked", "newRev"] as const) {
    const rev = mode === "newRev" ? 2 : 1;
    const delayed = { ...delivery, rev, receivedAt: notice.receivedAt + 1000,
      occurredAt: mode === "early" ? lateResponse.occurredAt : delivery.occurredAt };
    const input = [request, mode === "revoked" ? { ...notice, unavailable: "revoked" as const } : notice,
      lateResponse, delayed];
    const state = snapshot(input, { obligations: waiting.obligations, rev });
    if (mode === "superseded") state.events[1].status = "superseded";
    const d = run(input, judge(input, deliver), state);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.canClose).toBe(false);
  }
});

test("R05 新修订撤回通知时，即使旧正文还在也要重核，补上新的正式通知才能结束", () => {
  const input = [request, delivery, lateResponse, notice];
  const original = run(input, judge(input, ack, deliver, notify));
  const withdrawn = { ...notice, revision: "2", unavailable: "deleted" as const };
  const changed = [...input, withdrawn];
  const state = snapshot(changed, { obligations: original.obligations });
  state.events = state.events.map(e => e.seq < 5 ? { ...e, status: "processed" } : e);
  const d = run(changed, judge([]), state);
  expect(d.obligations[0].progress).toBe("delivered");
  expect(d.canClose).toBe(false);
  const replacement = { ...notice, nativeId: "new-notice" };
  const restored = snapshot([...changed, replacement], { obligations: d.obligations });
  restored.events = restored.events.map(e => e.seq < 6 ? { ...e, status: "processed" } : e);
  const fixed = run([...changed, replacement], judge([replacement], change("notify", replacement)), restored);
  expect(fixed.canClose).toBe(true);
  expect(fixed.obligations[0].evidence).toContainEqual(ref(replacement));
});

const notice2 = { ...notice, nativeId: "notice2", occurredAt: notice.occurredAt + 10 };
const delayed = { ...delivery, receivedAt: notice.receivedAt + 1000 };

test("R14 两次正式通知分批先到，补验逐条核销，不清同一人的另一项责任和无关事件", () => {
  const first = [request, lateResponse, notice];
  const one = run(first, judge(first, ack, notify));
  const pair = [...first, notice2];
  const state = snapshot(pair, { obligations: one.obligations, decidedSeq: 2 });
  state.events[0].status = state.events[1].status = "processed";
  const two = run(pair, judge([notice2], change("notify", notice2)), state);
  expect(two.pendingSeqs).toEqual([3, 4]);
  const input = [...pair, delayed];
  const s = snapshot(input, { obligations: structuredClone(two.obligations), decidedSeq: 2 });
  s.events[0].status = s.events[1].status = "processed";
  const verify = judge([delayed], deliver);
  const done = run(input, verify, s);
  expect(done.pendingSeqs).toEqual([]);
  expect(done.canClose).toBe(true);
  expect(done.obligations[0].progress).toBe("notified");
  expect(run([...input, notice2], verify, { ...s, obligations: done.obligations })).toEqual(done);

  const other = { ...notice, nativeId: "other-notice" };
  const next = [...pair, other, approval];
  const waiting = run(next, judge(next, ack, change("notify", notice, notice2),
    { ...change("notify", other), purpose: "另一项结果" }));
  const mixed = [...next, delayed];
  const both = snapshot(mixed, { obligations: structuredClone(waiting.obligations), decidedSeq: 2 });
  both.events[0].status = both.events[1].status = "processed";
  const partial = run(mixed, verify, both);
  expect(partial.pendingSeqs).toEqual([5, 6]);
  expect(partial.obligations.find(o => o.deliverable === "另一项结果")?.progress).toBe("pending");
  expect(partial.canClose).toBe(false);
});

test("R05 最后一条正式通知被替代或撤回仍认前一条，两条都撤回后不拿普通回应抵销", () => {
  const input = [request, lateResponse, notice, notice2, delayed];
  const d = run(input, judge(input, ack, change("notify", notice2, notice), deliver));
  expect(d.canClose).toBe(true);
  for (const mode of ["superseded", "deleted"] as const) {
    const s = snapshot(input, { obligations: structuredClone(d.obligations), decidedSeq: 5 });
    s.events = s.events.map(e => ({ ...e, status: "processed" }));
    const current = [...input];
    if (mode === "superseded") s.events[3].status = mode;
    else current[3] = { ...notice2, unavailable: mode };
    const fallback = run(current, judge([]), s);
    expect(fallback.obligations[0].progress).toBe("notified");
    expect(fallback.canClose).toBe(true);
    s.events[2].status = "superseded";
    const none = run(current, judge([]), { ...s, obligations: fallback.obligations });
    expect(none.obligations[0].progress).toBe("delivered");
    expect(none.canClose).toBe(false);
  }
});

const unknown = { ...draft, kind: "receipt" as const, nativeId: "send-result", revision: "z", actionRef: "send#1",
  state: "unknown" as const, occurredAt: notice.occurredAt, receivedAt: notice.receivedAt };
const sent = { ...unknown, revision: "a", state: "sent" as const, receivedAt: unknown.receivedAt + 100 };

test("R14 同原件的 unknown 更新为 sent，无需先把旧修订标成被替代，乱序重放不倒退", () => {
  for (const pair of [[unknown, sent], [sent, unknown]]) {
    const input = [request, delivery, ...pair];
    const judgment = judge(input, deliver, change("notify", sent));
    const d = run(input, judgment);
    expect(d.obligations[0].progress).toBe("notified");
    expect(d.obligations[0].evidence).toContainEqual(ref(sent));
    expect(d.pendingSeqs).toEqual([]);
    expect(d.canClose).toBe(true);
    expect(run([...input, sent], judgment, snapshot(input, { obligations: d.obligations }))).toEqual(d);
  }
});

test("R14 原通知等对账，重启后只补同一发送回执的终局修订也能核销旧待办", () => {
  const first = [request, delivery, unknown];
  const waiting = run(first, judge(first, deliver, change("notify", unknown)));
  expect(waiting.pendingSeqs).toEqual([3]);
  expect(waiting.canClose).toBe(false);
  const input = [...first, sent];
  const state = snapshot(input, { obligations: structuredClone(waiting.obligations), decidedSeq: 2 });
  state.events[0].status = state.events[1].status = "processed";
  const done = run(input, judge([sent]), state);
  expect(done.pendingSeqs).toEqual([]);
  expect(done.canClose).toBe(true);
  expect(done.obligations[0].evidence).toContainEqual(ref(sent));
  expect(run(input, judge([sent]), { ...state, obligations: done.obligations })).toEqual(done);
});

test("R14 发送终局冲突、修订换身份或原件不可查只提示对账，不能提示重新发", () => {
  for (const previous of [
    { ...unknown, state: "failed" as const }, { ...unknown, actionRef: "send#2" },
    { ...unknown, target: { ...target, recipientKey: "P2" } }, { ...unknown, actorKey: "unknown-actor" },
    { ...unknown, unavailable: "missing" as const }, { ...unknown, actionRef: "" },
  ]) {
    const input = [request, delivery, previous, sent];
    const d = run(input, judge(input, deliver, change("notify", sent)));
    expect(d.canClose).toBe(false);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.missing.join(" ")).toContain("对账");
    expect(d.missing.join(" ")).not.toMatch(/请把结果告诉|再发送|重发|重新拟|确认草稿/);
  }
});

test("R14 同原件跨版、旧修订缺失或发送动作编号为空时没有可采信的终局", () => {
  const latest = { ...sent, rev: 2 };
  const input = [request, { ...delivery, rev: 2 }, unknown, latest];
  for (const current of [input, input.filter(f => f !== unknown), [request, delivery, { ...sent, actionRef: " " }]]) {
    const state = current[1] === delivery ? snapshot(current) : snapshot(input, { rev: 2 });
    const d = run(current, judge(current, deliver, change("notify", sent)), state);
    expect(d.canClose).toBe(false);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.missing.join(" ")).toContain("对账");
    expect(d.missing.join(" ")).not.toMatch(/请把结果告诉|再发送|重发|重新拟/);
  }
});

test("R14 最后一次通知被撤回与迟到验收一起抵达，仅核销这项责任已经核过的事件", () => {
  const first = [request, lateResponse, notice, notice2];
  const waiting = run(first, judge(first, ack, change("notify", notice, notice2)));
  const withdrawn = { ...notice2, unavailable: "deleted" as const };
  const input = [request, lateResponse, notice, withdrawn, delayed];
  const s = snapshot(input, { obligations: waiting.obligations, decidedSeq: 2 });
  s.events[0].status = s.events[1].status = "processed";
  for (const seen of [[delayed], [withdrawn, delayed]]) {
    const d = run(input, judge(seen, deliver), s);
    expect(d.obligations[0].progress).toBe("notified");
    expect(d.pendingSeqs).toEqual([]);
    expect(d.canClose).toBe(true);
  }
});

function expectReconcileOnly(d: Decision) {
  expect(d.canClose).toBe(false);
  expect(d.obligations[0].progress).toBe("delivered");
  expect(d.missing.join(" ")).toContain("对账");
  expect(d.missing.join(" ")).not.toMatch(/请把结果告诉|再发送|重发|重新拟|确认草稿/);
}

test("R14 P1 引用的异常回执只读得到 P2，缺失的新原件不能让 P1 的待确认草稿变成发送建议", () => {
  const wrong = { ...unknown, target: { ...target, recipientKey: "P2" } };
  const prepared = { ...draft, state: "prepared" as const, occurredAt: sent.occurredAt + 10 };
  const input = [request, delivery, prepared, wrong, sent];
  const s = snapshot(input);
  for (const current of [input.slice(0, 4), [...input.slice(0, 4), { ...sent, unavailable: "missing" as const }]]) {
    for (const cited of [wrong, sent]) {
      const d = run(current, judge(input, deliver, change("notify", cited)), s);
      expectReconcileOnly(d);
      expect(d.pendingSeqs).toEqual([4, 5]);
      expectReconcileOnly(run(current, judge(input), { ...s, obligations: structuredClone(d.obligations) }));
    }
  }
});

test("R05 撤回按新修订追加，原通知无论是否被替代，补验后只核销本责任的通知和关联撤回", () => {
  const first = [request, notice, notice2];
  const waiting = run(first, judge(first, change("notify", notice, notice2)));
  for (const unavailable of ["deleted", "revoked"] as const) {
    const withdrawal = { ...notice2, revision: "withdrawn", unavailable };
    const input = [...first, withdrawal, delayed];
    for (const status of ["pending", "superseded"] as const) {
      const s = snapshot(input, { obligations: structuredClone(waiting.obligations), decidedSeq: 1 });
      s.events[0].status = "processed";
      s.events[2].status = status;
      for (const seen of [[delayed], [withdrawal, delayed]]) {
        const j = judge(seen, deliver);
        const d = run(input, j, s);
        expect(d.obligations[0].progress).toBe("notified");
        expect(d.pendingSeqs).toEqual([]);
        expect(d.canClose).toBe(true);
        expect(run(input, j, { ...s, obligations: d.obligations })).toEqual(d);
        for (const absent of [notice2, withdrawal]) {
          const partial = run(input.filter(f => f !== absent), j, s);
          expect(partial.pendingSeqs).toContain(4);
          expect(partial.canClose).toBe(false);
        }
      }
    }
  }
});

test("R05 不核销缺原件、身份不符或另一责任的撤回，也不靠撤回本身交差", () => {
  const other = { ...notice, nativeId: "other" };
  const first = [request, notice, notice2, other];
  const waiting = run(first, judge(first, change("notify", notice, notice2), { ...change("notify", other), purpose: "另一个结果" }));
  const removed = { ...notice2, revision: "new", unavailable: "deleted" as const };
  const unrelated = { ...other, revision: "new", unavailable: "revoked" as const };
  for (const patch of [{}, { unavailable: "missing" as const }, { recipientKey: "P2" }, { accountKey: "other" }]) {
    const input = [...first, { ...removed, ...patch }, unrelated, delayed];
    const state = snapshot(input, { obligations: waiting.obligations });
    const d = run(input, judge([delayed], deliver), state);
    // 跨账号的同名消息独立待核，不能让原账号第 3 条仍有效的通知失效。
    const expected = "accountKey" in patch ? [4, 5, 6] : Object.keys(patch).length ? [3, 4, 5, 6] : [4, 6];
    expect(d.pendingSeqs).toEqual(expected);
    expect(d.canClose).toBe(false);
    state.events[1].status = "superseded";
    expect(run(input, judge([delayed], deliver), state).pendingSeqs).toContain(5);
  }
});

test("R14 重启后从已替代的 unknown 定位同一发送，只有新的可信 sent 能核销", () => {
  const first = [request, delivery, unknown];
  const waiting = run(first, judge(first, deliver, change("notify", unknown)));
  const input = [...first, sent];
  const s = snapshot(input, { obligations: structuredClone(waiting.obligations), decidedSeq: 3 });
  s.events[0].status = s.events[1].status = "processed";
  s.events[2].status = "superseded";
  const j = judge([sent]);
  const done = run(input, j, s);
  expect(done.canClose).toBe(true);
  expect(done.pendingSeqs).toEqual([]);
  expect(done.obligations[0].progress).toBe("notified");
  expect(done.obligations[0].evidence).toContainEqual(ref(sent));
  expect(run(input, j, { ...s, obligations: done.obligations })).toEqual(done);
});

test("R14 被替代的回执不能确权，原件不全、身份漂移、动作或版本冲突仍要对账", () => {
  const first = [request, delivery, unknown];
  const waiting = run(first, judge(first, deliver, change("notify", unknown)));
  const input = [...first, sent];
  const s = snapshot(input, { obligations: waiting.obligations, decidedSeq: 3 });
  s.events[0].status = s.events[1].status = "processed";
  s.events[2].status = "superseded";
  for (const current of [input.filter(f => f !== unknown), first, ...[
    { actionRef: "different" }, { actorKey: "other" }, { target: { ...target, recipientKey: "P2" } },
    { unavailable: "missing" as const }, { state: "unknown" as const },
  ].map(patch => [...first, { ...sent, ...patch }])]) {
    expectReconcileOnly(run(current, judge([sent]), s));
  }
  expectReconcileOnly(run([request, { ...delivery, rev: 2 }, unknown, { ...sent, rev: 2 }],
    judge([sent]), { ...s, rev: 2 }));
});

test("R14 被替代的 sent 不能覆盖当前 unknown，旧回执也不能单独结单", () => {
  const first = [request, delivery, sent];
  const before = run(first, judge(first, deliver, change("notify", sent)));
  for (const input of [first, [...first, unknown]]) {
    const state = snapshot(input, { obligations: before.obligations, decidedSeq: 3 });
    state.events[0].status = state.events[1].status = "processed";
    state.events[2].status = "superseded";
    const d = run(input, judge(input.slice(3)), state);
    expect(d.canClose).toBe(false);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.obligations[0].evidence).not.toContainEqual(ref(unknown));
  }
});
