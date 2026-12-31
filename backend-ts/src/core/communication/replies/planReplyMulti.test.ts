import { describe, expect, test } from "bun:test";
import {
  type Conversation,
  type DeliveryFact,
  type Fact,
  type Obligation,
} from "../../matters/contracts.ts";
import { planReply } from "./index.ts";
import {
  buildBaseline,
  channel,
  deliveryFact,
  evidenceOf,
  failedDraftFact,
  makeChat,
  makeDecision,
  makeObligation,
  originalTarget,
  v,
} from "./testHelpers.ts";

describe("planReply — 四项续修反例（无obligationId未知回执、judgment失败部署、多责任草稿归属、同责任历史失败时序）", () => {
  test("1. 多责任下无 obligationId 的 unknown 回执归属不清，必须 reconcile", () => {
    const b = buildBaseline();
    const unknownRcpt: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-multi-unknown",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: failedDraftFact.occurredAt + 3_000,
      receivedAt: failedDraftFact.receivedAt + 3_000,
      ref: "fake-dws:rcpt-multi-unknown",
      rev: 1,
      actionRef: "action:send:multi-unknown",
      target: { ...originalTarget },
      state: "unknown",
    };
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-multi",
      attemptRef: "fixture:attempt:b-multi",
      environment: "TEST",
      commit: "2222222222222222222222222222222222222222",
      servedVersion: "2222222222222222222222222222222222222222",
      ref: "fake-ci:ci-b-multi",
    };
    const obA = makeObligation(b.conversation.request, {
      id: "ob-a",
      deliverableKey: "deploy:DEV:A",
      evidence: [evidenceOf(deliveryFact)],
    });
    const obB = makeObligation(b.conversation.request, {
      id: "ob-b",
      deliverableKey: "deploy:TEST:B",
      evidence: [evidenceOf(ciB)],
    });
    const d = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [obA, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciB)],
      changes: [{
        request: b.conversation.request,
        purpose: "send_reply_unknown",
        proposal: "notify",
        evidence: [evidenceOf(unknownRcpt)],
      }],
    });
    const c: Conversation = {
      ...b.conversation,
      facts: [...b.conversation.facts, ciB, unknownRcpt],
    };
    expect(planReply(b.snapshot, d, c)).toMatchObject({ status: "reconcile" });
  });

  test("2. 仅 judgment.evidence 有失败或待定部署时也必须拦住成功稿", () => {
    for (const badState of ["failed", "pending"] as const) {
      // 2a. 责任本身未挂交付证据，仅 judgment.evidence 含失败/待定部署 -> stale
      const b1 = buildBaseline();
      const badDelivery: DeliveryFact = {
        ...deliveryFact,
        nativeId: "ci-only-judgment-" + badState,
        attemptRef: "fixture:attempt:judgment-" + badState,
        state: badState,
        servedVersion: null,
        ref: "fake-ci:judgment-" + badState,
      };
      const d1 = makeDecision(b1.snapshot, b1.conversation.request, {
        obligation: { progress: "delivered", evidence: [] },
        evidence: [b1.conversation.request, evidenceOf(badDelivery)],
      });
      const c1: Conversation = {
        ...b1.conversation,
        facts: [...b1.conversation.facts.filter(f => f.nativeId !== "ci1"), badDelivery],
      };
      expect(planReply(b1.snapshot, d1, c1).status, `ob-empty:${badState}`).toBe("stale");

      // 2b. 无责任（obligations=[]）且仅 judgment.evidence 含失败/待定部署 -> stale
      const d2 = makeDecision(b1.snapshot, b1.conversation.request, {
        obligations: [],
        evidence: [b1.conversation.request, evidenceOf(badDelivery)],
      });
      expect(planReply(b1.snapshot, d2, c1).status, `no-ob:${badState}`).toBe("stale");

      // 2c. 责任挂旧成功部署，judgment.evidence 新增更晚失败/待定部署（未归属别项）-> stale
      const b3 = buildBaseline();
      const laterBad: DeliveryFact = {
        ...deliveryFact,
        nativeId: "ci-judgment-later-" + badState,
        attemptRef: "fixture:attempt:judgment-later-" + badState,
        state: badState,
        servedVersion: null,
        occurredAt: deliveryFact.occurredAt + 20_000,
        receivedAt: deliveryFact.receivedAt + 20_000,
        ref: "fake-ci:judgment-later-" + badState,
      };
      const d3 = makeDecision(b3.snapshot, b3.conversation.request, {
        obligation: { progress: "delivered", evidence: [evidenceOf(deliveryFact)] },
        evidence: [b3.conversation.request, evidenceOf(deliveryFact), evidenceOf(laterBad)],
      });
      const c3: Conversation = { ...b3.conversation, facts: [...b3.conversation.facts, laterBad] };
      expect(planReply(b3.snapshot, d3, c3).status, `later-judgment:${badState}`).toBe("stale");
    }
  });

  test("3. 同无分段请求下 A 已通知 B 未通知不能放行 A 旧稿（草稿归属不清先拦），按 segmentId 分段后各自独立", () => {
    const b = buildBaseline();
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-unseg",
      attemptRef: "fixture:attempt:b-unseg",
      environment: "DEV",
      commit: "3333333333333333333333333333333333333333",
      servedVersion: "3333333333333333333333333333333333333333",
      ref: "fake-ci:ci-b-unseg",
    };
    const noticeA = makeChat({ nativeId: "e-a-notified", chatKey: "C2", text: "A 已部署到 DEV" });
    const obA: Obligation = makeObligation(b.conversation.request, {
      id: "ob-a",
      deliverableKey: "deploy:DEV:A",
      progress: "notified",
      evidence: [evidenceOf(deliveryFact), evidenceOf(noticeA)],
    });
    const obB: Obligation = makeObligation(b.conversation.request, {
      id: "ob-b",
      deliverableKey: "deploy:DEV:B",
      progress: "delivered",
      evidence: [evidenceOf(ciB)],
    });

    // 3a. A 已通知、B 未通知，且共用同一无分段请求 -> 草稿无 obligationId，不能放行 A 旧稿，返回 clarify
    const dMixed = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [obA, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciB), evidenceOf(noticeA)],
      changes: [{
        obligationId: "ob-a",
        request: b.conversation.request,
        purpose: "notify_a_dev",
        proposal: "notify",
        evidence: [evidenceOf(noticeA)],
      }],
    });
    const cMixed: Conversation = { ...b.conversation, facts: [...b.conversation.facts, ciB, noticeA] };
    expect(planReply(b.snapshot, dMixed, cMixed)).toMatchObject({ status: "clarify" });

    // 3b. 同无分段请求下两条责任均未通知时，草稿同样缺少责任归属 -> clarify
    const dBothOpen = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [{ ...obA, progress: "delivered", evidence: [evidenceOf(deliveryFact)] }, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciB)],
    });
    expect(planReply(b.snapshot, dBothOpen, { ...b.conversation, facts: [...b.conversation.facts, ciB] }))
      .toMatchObject({ status: "clarify" });

    // 3c. 拆分为明确 segmentId（s1=A 已通知、s2=B 未通知）后：
    // s1 已通知返回 skip；s2 仅替换 request 但沿用 A 正文（且 B0 draft 无 obligationId/segmentId 绑定）必须拦住 clarify
    const segA = { ...b.conversation.request, segmentId: "s1" };
    const segB = { ...b.conversation.request, segmentId: "s2" };
    const obASeg: Obligation = { ...obA, request: segA };
    const obBSeg: Obligation = { ...obB, request: segB };
    const dSegA = makeDecision(b.snapshot, segA, {
      obligations: [obASeg, obBSeg],
      evidence: [segA, evidenceOf(deliveryFact), evidenceOf(noticeA)],
      changes: [{
        obligationId: "ob-a",
        request: segA,
        purpose: "notify_a_dev",
        proposal: "notify",
        evidence: [evidenceOf(noticeA)],
      }],
    });
    expect(planReply(b.snapshot, dSegA, { ...cMixed, request: segA })).toMatchObject({ status: "skip" });

    const dSegB = makeDecision(b.snapshot, segB, {
      obligations: [obASeg, obBSeg],
      evidence: [segB, evidenceOf(ciB)],
      changes: [{
        obligationId: "ob-a",
        request: segA,
        purpose: "notify_a_dev",
        proposal: "notify",
        evidence: [evidenceOf(noticeA)],
      }],
    });
    // 沿用 A 正文且仅切 request=s2 -> 禁止放行 A 正文，返回 clarify
    const segBWithADraft = planReply(b.snapshot, dSegB, { ...cMixed, request: segB });
    expect(segBWithADraft).toMatchObject({ status: "clarify" });
    expect(JSON.stringify(segBWithADraft)).not.toContain("A 分支已部署到 DEV");

    // 不猜正文文本：即使换成 B 文案，只要同目标仍有多条责任且草稿无结构化绑定，同样先 clarify
    const cSegBBText: Conversation = {
      ...cMixed,
      request: segB,
      draft: { ...cMixed.draft!, text: "B 分支已部署到 DEV，麻烦看下。" },
    };
    expect(planReply(b.snapshot, dSegB, cSegBBText)).toMatchObject({ status: "clarify" });

    // 单责任明确针对 s2（且 noticeA 已归属 s1）时，返回 B 正文与 segB
    const dSingleSegB = makeDecision(b.snapshot, segB, {
      obligations: [obBSeg],
      evidence: [segB, evidenceOf(ciB)],
      changes: [{
        obligationId: "ob-a",
        request: segA,
        purpose: "notify_a_dev",
        proposal: "notify",
        evidence: [evidenceOf(noticeA)],
      }],
    });
    expect(planReply(b.snapshot, dSingleSegB, cSegBBText)).toMatchObject({
      status: "draft",
      request: segB,
      text: "B 分支已部署到 DEV，麻烦看下。",
    });
  });

  test("4. 同责任历史失败（含迟到到达）不推翻后续可信成功；实际更晚发生的失败仍拦截旧成功稿", () => {
    // 4a. 同责任历史失败（早发生、早到达）+ 后续成功均在 ob.evidence 中 -> 放行 draft
    const b1 = buildBaseline();
    const earlierFail: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-hist-fail-1",
      attemptRef: "fixture:attempt:0",
      state: "failed",
      servedVersion: null,
      occurredAt: deliveryFact.occurredAt - 180_000,
      receivedAt: deliveryFact.receivedAt - 180_000,
      ref: "fake-ci:ci-hist-fail-1",
    };
    const d1 = makeDecision(b1.snapshot, b1.conversation.request, {
      obligation: { progress: "delivered", evidence: [evidenceOf(earlierFail), evidenceOf(deliveryFact)] },
      evidence: [b1.conversation.request, evidenceOf(earlierFail), evidenceOf(deliveryFact)],
    });
    const c1: Conversation = { ...b1.conversation, facts: [...b1.conversation.facts, earlierFail] };
    expect(planReply(b1.snapshot, d1, c1).status).toBe("draft");

    // 4b. 同责任历史失败迟到（occurredAt 早于成功，receivedAt 晚于成功）-> 仍不推翻后续成功，放行 draft
    const lateHistFail: DeliveryFact = {
      ...earlierFail,
      nativeId: "ci-hist-fail-late",
      receivedAt: deliveryFact.receivedAt + 30_000,
      ref: "fake-ci:ci-hist-fail-late",
    };
    const d2 = makeDecision(b1.snapshot, b1.conversation.request, {
      obligation: { progress: "delivered", evidence: [evidenceOf(lateHistFail), evidenceOf(deliveryFact)] },
      evidence: [b1.conversation.request, evidenceOf(lateHistFail), evidenceOf(deliveryFact)],
    });
    const c2: Conversation = { ...b1.conversation, facts: [...b1.conversation.facts, lateHistFail] };
    expect(planReply(b1.snapshot, d2, c2).status).toBe("draft");

    // 4c. 同责任实际更晚发生的失败/待定（occurredAt 晚于成功）-> 必须拦截返回 stale
    for (const badState of ["failed", "pending"] as const) {
      const laterFail: DeliveryFact = {
        ...deliveryFact,
        nativeId: "ci-later-" + badState,
        attemptRef: "fixture:attempt:2",
        state: badState,
        servedVersion: null,
        occurredAt: deliveryFact.occurredAt + 30_000,
        receivedAt: deliveryFact.receivedAt + 30_000,
        ref: "fake-ci:ci-later-" + badState,
      };
      const d3 = makeDecision(b1.snapshot, b1.conversation.request, {
        obligation: { progress: "delivered", evidence: [evidenceOf(deliveryFact), evidenceOf(laterFail)] },
        evidence: [b1.conversation.request, evidenceOf(deliveryFact), evidenceOf(laterFail)],
      });
      const c3: Conversation = { ...b1.conversation, facts: [...b1.conversation.facts, laterFail] };
      expect(planReply(b1.snapshot, d3, c3).status, badState).toBe("stale");
    }
  });

  test("5. 未归属的 B TEST 成功不能覆盖 A DEV 失败、推迟 A 通知基准或绕过未绑定 sent 对账", () => {
    const ciBTestOk: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-test-ok",
      attemptRef: "fixture:attempt:b-test",
      environment: "TEST",
      commit: "4444444444444444444444444444444444444444",
      servedVersion: "4444444444444444444444444444444444444444",
      state: "succeeded",
      occurredAt: deliveryFact.occurredAt + 120_000,
      receivedAt: deliveryFact.receivedAt + 120_000,
      ref: "fake-ci:ci-b-test-ok",
    };

    // 5a. A DEV 失败 + judgment.evidence 含未归属 B TEST 更晚成功 -> 不得覆盖 A 失败，必须 stale
    const b1 = buildBaseline();
    const ciADevFail: DeliveryFact = {
      ...deliveryFact,
      state: "failed",
      servedVersion: null,
    };
    const d1 = makeDecision(b1.snapshot, b1.conversation.request, {
      obligation: { progress: "delivered", evidence: [evidenceOf(ciADevFail)] },
      evidence: [b1.conversation.request, evidenceOf(ciADevFail), evidenceOf(ciBTestOk)],
    });
    const c1: Conversation = {
      ...b1.conversation,
      facts: [...b1.conversation.facts.filter(f => f.nativeId !== "ci1"), ciADevFail, ciBTestOk],
    };
    expect(planReply(b1.snapshot, d1, c1)).toMatchObject({ status: "stale" });

    // 5b. A DEV 11:58 成功、11:59 已通知 A，judgment.evidence 含 12:00 未归属 B TEST 成功 -> 不得推迟 A 基准，仍可 skip
    const b2 = buildBaseline();
    const noticeA = makeChat({
      nativeId: "e-a-notified-1159",
      chatKey: "C2",
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      text: "A 已部署到 DEV",
    });
    const d2 = makeDecision(b2.snapshot, b2.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(noticeA)] },
      nextKind: "close",
      evidence: [b2.conversation.request, evidenceOf(deliveryFact), evidenceOf(noticeA), evidenceOf(ciBTestOk)],
      changes: [{
        obligationId: "ob-1",
        request: b2.conversation.request,
        purpose: "owner_notified_a_dev",
        proposal: "notify",
        evidence: [evidenceOf(noticeA)],
      }],
    });
    const c2: Conversation = { ...b2.conversation, facts: [...b2.conversation.facts, noticeA, ciBTestOk] };
    expect(planReply(b2.snapshot, d2, c2)).toMatchObject({ status: "skip" });

    // 5c. A DEV 11:58 成功、11:59 未绑定 sent 回执，judgment.evidence 含 12:00 未归属 B TEST 成功 -> 不得绕过对账，必须 reconcile
    const b3 = buildBaseline();
    const unboundSentAt1159: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-1159-unbound",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      ref: "fake-dws:rcpt-1159-unbound",
      rev: 1,
      actionRef: "action:send:1159-unbound",
      target: { ...originalTarget },
      state: "sent",
    };
    const d3 = makeDecision(b3.snapshot, b3.conversation.request, {
      obligation: { progress: "delivered", evidence: [evidenceOf(deliveryFact)] },
      evidence: [b3.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciBTestOk)],
    });
    const c3: Conversation = { ...b3.conversation, facts: [...b3.conversation.facts, unboundSentAt1159, ciBTestOk] };
    expect(planReply(b3.snapshot, d3, c3)).toMatchObject({ status: "reconcile" });

    // 5d. 即便同责任 evidence 同时放了 DEV 失败与更晚 TEST 成功，不同环境也不能覆盖 DEV 失败 -> stale
    const d4 = makeDecision(b1.snapshot, b1.conversation.request, {
      obligation: { progress: "delivered", evidence: [evidenceOf(ciADevFail), evidenceOf(ciBTestOk)] },
      evidence: [b1.conversation.request, evidenceOf(ciADevFail), evidenceOf(ciBTestOk)],
    });
    expect(planReply(b1.snapshot, d4, c1)).toMatchObject({ status: "stale" });
  });

  test("6. 同一消息整条无责任无分句 unknown 对各可能分句均须 reconcile，且不放宽正向确权", () => {
    const b = buildBaseline();
    const seg1 = { ...b.conversation.request, segmentId: "s1" };
    const seg2 = { ...b.conversation.request, segmentId: "s2" };
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-seg2",
      attemptRef: "fixture:attempt:b-seg2",
      environment: "TEST",
      commit: "5555555555555555555555555555555555555555",
      servedVersion: "5555555555555555555555555555555555555555",
      ref: "fake-ci:ci-b-seg2",
    };
    const unknownWholeMsg: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-whole-unknown",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: failedDraftFact.occurredAt + 4_000,
      receivedAt: failedDraftFact.receivedAt + 4_000,
      ref: "fake-dws:rcpt-whole-unknown",
      rev: 1,
      actionRef: "action:send:whole-unknown",
      target: { ...originalTarget },
      state: "unknown",
    };
    const ob1 = makeObligation(seg1, { id: "ob-1", deliverableKey: "deploy:DEV:A", evidence: [evidenceOf(deliveryFact)] });
    const ob2 = makeObligation(seg2, { id: "ob-2", deliverableKey: "deploy:TEST:B", evidence: [evidenceOf(ciB)] });
    const cBase: Conversation = { ...b.conversation, facts: [...b.conversation.facts, ciB, unknownWholeMsg] };

    // 整条消息无 obligationId、无 segmentId 的 unknown 回执 -> 对 s1 和 s2 均须 reconcile
    for (const seg of [seg1, seg2]) {
      const d = makeDecision(b.snapshot, seg, {
        obligations: [ob1, ob2],
        evidence: [seg, evidenceOf(deliveryFact), evidenceOf(ciB)],
        changes: [{
          request: b.conversation.request,
          purpose: "whole_msg_unknown",
          proposal: "notify",
          evidence: [evidenceOf(unknownWholeMsg)],
        }],
      });
      expect(planReply(b.snapshot, d, { ...cBase, request: seg }).status, seg.segmentId).toBe("reconcile");
    }

    // 不放宽正向确权：整条消息无 obligationId、无 segmentId 的 notify 变更不能帮 s1 通过已通知确权 skip
    const wholeNotice = makeChat({ nativeId: "e-whole-notice", chatKey: "C2", text: "部署好了" });
    const dPositiveUnseg = makeDecision(b.snapshot, seg1, {
      obligations: [{ ...ob1, progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(wholeNotice)] }, ob2],
      nextKind: "close",
      evidence: [seg1, evidenceOf(deliveryFact), evidenceOf(wholeNotice)],
      changes: [{
        request: b.conversation.request,
        purpose: "whole_msg_notify",
        proposal: "notify",
        evidence: [evidenceOf(wholeNotice)],
      }],
    });
    const cPositive: Conversation = { ...b.conversation, request: seg1, facts: [...b.conversation.facts, ciB, wholeNotice] };
    expect(planReply(b.snapshot, dPositiveUnseg, cPositive)).toMatchObject({ status: "clarify" });
  });
});
