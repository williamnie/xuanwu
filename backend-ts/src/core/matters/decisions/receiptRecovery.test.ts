import { expect, test } from "bun:test";
import type { Decision, Evidence, Fact, Judgment, MatterSnapshot } from "../contracts.ts";
import { reduceMatter } from "./index.ts";

type Receipt = Extract<Fact, { kind: "receipt" }>;
const channel = { source: "fake-chat", accountKey: "owner", chatKey: "C1" };
const target = { ...channel, recipientKey: "P1" };
const system = {
  v: 1, revision: "1", source: "fake-tool", accountKey: "fixture", actorKey: "tool", chatKey: null,
  origin: "program", occurredAt: 20, receivedAt: 20,
} as const;
const request: Fact = {
  ...system, ...channel, kind: "chat", nativeId: "request", ref: "chat:request", actorKey: "P1",
  origin: "other", direction: "incoming", recipientKey: "owner", text: "部署后告诉我", occurredAt: 10, receivedAt: 10,
};
const delivery: Extract<Fact, { kind: "delivery" }> = {
  ...system, kind: "delivery", nativeId: "delivery", ref: "ci:result", rev: 1, attemptRef: "try1",
  state: "succeeded", commit: "m", servedVersion: "m", environment: "DEV",
};
const draft: Extract<Fact, { kind: "draft" }> = {
  ...system, kind: "draft", nativeId: "draft", ref: "draft:1", rev: 1, target, state: "prepared",
};
const unknown: Receipt = {
  ...system, kind: "receipt", nativeId: "receipt", ref: "send:1", rev: 1, target, actionRef: "send1",
  state: "unknown", occurredAt: 30, receivedAt: 30,
};
const sent: Receipt = { ...unknown, revision: "2", state: "sent", receivedAt: 40 };
const other: Receipt = { ...unknown, target: { ...target, recipientKey: "P2" } };
const prefix = [request, delivery, draft];

function ref({ source, accountKey, kind, nativeId, revision }: Fact): Evidence {
  return { source, accountKey, kind, nativeId, revision };
}

function change(proposal: Judgment["changes"][number]["proposal"], f: Fact) {
  return { proposal, purpose: "告知部署结果", request: ref(request), evidence: [ref(f)] };
}

// 每轮只带回合同中的责任与事件。缺页时保留原序号，后续轮次默认只读新回执，不重提通知。
function decide(
  older: Receipt, facts: Fact[], changes: Judgment["changes"], previous?: Decision,
  superseded: boolean | "absent" = false, rev = 1,
): Decision {
  const input = [...prefix, older, sent];
  const snapshot: MatterSnapshot = {
    v: 1, matterId: "M1", rev, state: "open", goal: "部署", intents: [], watermarks: [],
    lastSeq: input.length, decidedSeq: previous ? (superseded ? 4 : 3) : 0,
    obligations: structuredClone(previous?.obligations ?? []),
    events: input.map((f, i) => ({
      seq: i + 1, evidence: ref(f),
      status: i === 3 && superseded ? "superseded" : previous && i < 3 ? "processed" : "pending",
    })),
  };
  if (superseded === "absent") snapshot.events = snapshot.events.filter(e => e.seq !== 4);
  const result = reduceMatter(snapshot, [request, { ...delivery, rev }, { ...draft, rev }, ...facts], {
    choice: "attach", candidates: ["M1"], evidence: (previous ? [sent] : input).map(ref),
    changes: previous ? changes : [change("deliver", delivery), ...changes],
    reason: "核实发送结果", operations: [], next: { kind: "close", reason: "检查结单条件" },
  });
  if (result.status === "invalid") throw new Error(result.reason);
  return result.decision;
}

function expectReconcile(d: Decision) {
  expect(d.canClose).toBe(false);
  expect(d.obligations).toHaveLength(1);
  expect(d.obligations[0].progress).toBe("delivered");
  expect(d.missing.join(" ")).toContain("对账");
  expect(d.missing.join(" ")).not.toMatch(/请把结果告诉|再发送|重发|重新拟|确认草稿/);
}

test("R14 首轮明确通知但原件缺失，恢复后只补可信 sent 即可核销，不重复提通知", () => {
  for (const cited of [unknown, sent]) {
    for (const partial of [[unknown], [unknown, { ...sent, unavailable: "missing" as const }], [sent]]) {
      const first = decide(unknown, partial, [change("notify", cited)]);
      expectReconcile(first);
      for (const superseded of [true, false]) {
        const done = decide(unknown, [unknown, sent], [], first, superseded);
        expect(done.canClose).toBe(true);
        expect(done.pendingSeqs).toEqual([]);
        expect(done.obligations[0].progress).toBe("notified");
        expect(done.obligations[0].evidence).toContainEqual(ref(sent));
        expect(decide(unknown, [unknown, sent], [], done, superseded)).toEqual(done);
      }
    }
  }
});

test("R14 首轮没有通知提议，普通回应引用同组回执不授予通知用途", () => {
  const first = decide(unknown, [unknown], [change("respond", sent)]);
  expectReconcile(first);
  const d = decide(unknown, [unknown, sent], [], first, true);
  expect(d.obligations[0].progress).toBe("delivered");
  expect(d.canClose).toBe(false);
});

test("R14 无论首轮引用哪版，都保留异常回执组的身份依据，不给旧状态确权", () => {
  for (const cited of [other, sent]) {
    const first = decide(other, [other], [change("notify", cited)]);
    expectReconcile(first);
    expect(first.obligations[0].evidence).toContainEqual(ref(other));
    expect(first.obligations[0].evidence).toContainEqual(ref(sent));
  }
});

test("R14 旧 P2 新 P1 不能结单，旧版被替代、再次提议通知或旧证据只保留新版也不能绕过", () => {
  for (const cited of [sent, other]) {
    const first = decide(other, [other], [change("notify", cited)]);
    expectReconcile(first);
    const legacy = structuredClone(first);
    legacy.obligations[0].evidence = [ref(delivery), ref(cited)];
    for (const previous of [legacy, first]) {
      for (const changes of [[change("notify", sent)], []]) {
        for (const state of ["unknown", "sent", "failed"] as const) {
          const old = { ...other, state };
          const d = decide(old, [old, sent], changes, previous, true);
          expectReconcile(d);
          expect(d.pendingSeqs).toEqual([5]);
        }
      }
    }
  }
});

test("R14 首轮缺原件，恢复时仍缺依据或动作、版本、对象变化，只对账", () => {
  const first = decide(unknown, [unknown], [change("notify", sent)]);
  expectReconcile(first);
  for (const partial of [[unknown], [sent], [unknown, { ...sent, actionRef: "different" }],
    [unknown, { ...sent, target: other.target }], [unknown, { ...sent, state: "unknown" as const }],
    [unknown, { ...sent, occurredAt: 15 }]]) {
    expectReconcile(decide(unknown, partial, [], first, true));
  }
  expectReconcile(decide(unknown, [unknown, { ...sent, rev: 2 }], [change("notify", sent)], first, true, 2));
});

test("R14 旧 unknown 事件连续缺页时保持原待核用途与两版关联，仍只对账", () => {
  const first = decide(unknown, [unknown], [change("notify", unknown)]);
  expectReconcile(first);
  expect(first.obligations[0].conclusion).toBeDefined();
  let previous = first;
  for (const current of [[sent], [], [sent]]) {
    previous = decide(unknown, current, [], previous, "absent");
    expectReconcile(previous);
    expect(previous.obligations[0].conclusion).toBe(first.obligations[0].conclusion);
    expect(previous.obligations[0].evidence).toEqual(first.obligations[0].evidence);
  }
});

test("R14 三轮恢复及多次缺页后只补可信 sent，沿旧 unknown 核销一次", () => {
  for (const gaps of [1, 3]) {
    let previous = decide(unknown, [unknown], [change("notify", unknown)]);
    for (let i = 0; i < gaps; i++) previous = decide(unknown, [sent], [], previous, "absent");
    for (const superseded of [false, true]) {
      const done = decide(unknown, [unknown, sent], [], previous, superseded);
      expect(done.canClose).toBe(true);
      expect(done.pendingSeqs).toEqual([]);
      expect(done.obligations[0].progress).toBe("notified");
      expect(done.obligations[0].evidence.filter(e => e.kind === "receipt")).toHaveLength(2);
      expect(decide(unknown, [unknown, sent], [], done, superseded)).toEqual(done);
    }
  }
});

test("R14 缺页恢复后重核回执身份、动作、版本和通知时序，不复用中间轮的 sent", () => {
  const first = decide(unknown, [unknown], [change("notify", unknown)]);
  const gap = decide(unknown, [sent], [], first, "absent");
  for (const patch of [
    { actionRef: "other" }, { target: other.target }, { actorKey: "another" },
    { occurredAt: delivery.occurredAt - 1 }, { state: "unknown" as const },
  ]) {
    expectReconcile(decide(unknown, [unknown, { ...sent, ...patch }], [], gap, true));
  }
  expectReconcile(decide(unknown, [unknown, { ...sent, rev: 2 }], [], gap, true, 2));
  expectReconcile(decide(other, [other, sent], [], gap, true));
});

test("R14 暂缺事件不把普通关联或其他版本的待核用途转成当前通知", () => {
  for (const proposal of ["respond", "notify"] as const) {
    const rev = proposal === "notify" ? 2 : 1;
    const first = decide(unknown, [unknown], [change(proposal, unknown)]);
    const gap = decide(unknown, [{ ...sent, rev }], [], first, "absent", rev);
    expectReconcile(gap);
    expect(gap.obligations[0].conclusion).toBeUndefined();
    const current = { ...unknown, rev };
    const d = decide(current, [current, { ...sent, rev }], [], gap, true, rev);
    expect(d.obligations[0].progress).toBe("delivered");
    expect(d.canClose).toBe(false);
  }
});
