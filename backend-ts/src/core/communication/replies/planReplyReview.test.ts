import { describe, expect, test } from "bun:test";
import {
  type Conversation,
  type DeliveryFact,
  type Fact,
  type Obligation,
} from "../../matters/contracts.ts";
import { planReply } from "./index.ts";
import {
  basisOf,
  buildBaseline,
  channel,
  deliveryFact,
  evidenceOf,
  failedDraftFact,
  makeChat,
  makeDecision,
  makeObligation,
  originalTarget,
  reqFact,
  sample,
  v,
} from "./testHelpers.ts";

describe("planReply — 复核反例 ①②③④⑤", () => {
  test("① 引用证据在会话事实中缺失、修订变化、或部署从成功改为失败/待定时，必须拦住旧成功稿", () => {
    // 1. 决定/责任引用的交付证据 ci1 在 conversation.facts 中完全缺失 -> clarify
    const bMissing = buildBaseline();
    bMissing.conversation.facts = bMissing.conversation.facts.filter(f => f.nativeId !== "ci1");
    expect(planReply(bMissing.snapshot, bMissing.decision, bMissing.conversation)).toMatchObject({ status: "clarify" });

    // 2. 引用的交付证据出现新修订（即使仍为 succeeded）-> stale
    const bRevised = buildBaseline();
    const revisedDelivery: DeliveryFact = {
      ...deliveryFact,
      revision: "2",
      receivedAt: deliveryFact.receivedAt + 5_000,
    };
    bRevised.conversation.facts = [...bRevised.conversation.facts, revisedDelivery];
    expect(planReply(bRevised.snapshot, bRevised.decision, bRevised.conversation)).toMatchObject({ status: "stale" });

    // 3. 部署成功改为 failed 或 pending（同槽新修订，或同版本同环境的新尝试）-> stale，拦住旧成功稿
    for (const nextState of ["failed", "pending"] as const) {
      const bStateRev = buildBaseline();
      const downgradedRev: DeliveryFact = {
        ...deliveryFact,
        revision: "2",
        state: nextState,
        servedVersion: null,
        receivedAt: deliveryFact.receivedAt + 10_000,
      };
      bStateRev.conversation.facts = [...bStateRev.conversation.facts, downgradedRev];
      expect(planReply(bStateRev.snapshot, bStateRev.decision, bStateRev.conversation).status, `rev2:${nextState}`).toBe("stale");

      const bNewAttempt = buildBaseline();
      const downgradedAttempt: DeliveryFact = {
        ...deliveryFact,
        nativeId: "ci1-retry",
        attemptRef: deliveryFact.attemptRef,
        state: nextState,
        servedVersion: null,
        occurredAt: deliveryFact.occurredAt + 15_000,
        receivedAt: deliveryFact.receivedAt + 15_000,
        ref: "fake-ci:ci1-retry",
      };
      bNewAttempt.conversation.facts = [...bNewAttempt.conversation.facts, downgradedAttempt];
      expect(planReply(bNewAttempt.snapshot, bNewAttempt.decision, bNewAttempt.conversation).status, `attempt2:${nextState}`).toBe("stale");
    }

    // 4. 责任标为 delivered 但其唯一引用的交付本身就是 failed/pending -> 不得放行成功稿
    for (const badState of ["failed", "pending"] as const) {
      const bBad = buildBaseline();
      bBad.conversation.facts = bBad.conversation.facts.map(f =>
        f.nativeId === "ci1" && f.kind === "delivery" ? { ...f, state: badState, servedVersion: null } : f);
      expect(planReply(bBad.snapshot, bBad.decision, bBad.conversation).status, `direct:${badState}`).not.toBe("draft");
    }
  });

  test("② 跨会话通知须绑定同一责任与结果：B 到 TEST 不抵销 A 到 DEV，A 已通知附带稍后发报告不得放行重复稿", () => {
    // 1. 主人跨会话通知归属另一责任（B 到 TEST），不是 A 到 DEV -> 不得误判 stale，应放行 A 到 DEV 的草稿
    const bOtherEnv = buildBaseline();
    const segA = { ...bOtherEnv.conversation.request, segmentId: "s1" };
    const segB = { ...bOtherEnv.conversation.request, segmentId: "s2" };
    const ciTestB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-test-b",
      attemptRef: "fixture:attempt:test-b",
      environment: "TEST",
      commit: "1111111111111111111111111111111111111111",
      servedVersion: "1111111111111111111111111111111111111111",
      ref: "fake-ci:ci-test-b",
    };
    const bToTest = makeChat({
      nativeId: "e-b-test",
      chatKey: "C2",
      text: "B 已部署到 TEST，麻烦看下",
    });
    const obA = makeObligation(segA, {
      id: "ob-1",
      deliverableKey: "deploy:DEV:A",
      evidence: [evidenceOf(deliveryFact)],
    });
    const obB = makeObligation(segB, {
      id: "ob-2",
      deliverableKey: "deploy:TEST:B",
      deliverable: "把 B 部署到 TEST",
      progress: "notified",
      evidence: [evidenceOf(ciTestB), evidenceOf(bToTest)],
    });
    const dForA = makeDecision(bOtherEnv.snapshot, segA, {
      obligations: [obA, obB],
      evidence: [segA, evidenceOf(deliveryFact)],
      changes: [{
        obligationId: "ob-2",
        request: segB,
        purpose: "notify_b_test",
        proposal: "notify",
        evidence: [evidenceOf(bToTest)],
      }],
    });
    const cForA: Conversation = {
      ...bOtherEnv.conversation,
      request: segA,
      facts: [...bOtherEnv.conversation.facts, ciTestB, bToTest],
    };
    // B 到 TEST 不触发 A 过期或已通知（非 stale/skip），分句草稿缺绑定保守 clarify
    const planForA = planReply(bOtherEnv.snapshot, dForA, cForA);
    expect(planForA.status).toBe("clarify");
    // 当 A 为无分句独立单目标请求、B 归属另一收件人 P2 的独立请求时，A 正常放行 draft
    const reqB = { ...bOtherEnv.conversation.request, nativeId: "e-b-other-req" };
    const obAUnseg = makeObligation(bOtherEnv.conversation.request, {
      id: "ob-1",
      deliverableKey: "deploy:DEV:A",
      evidence: [evidenceOf(deliveryFact)],
    });
    const dOtherRecipient = makeDecision(bOtherEnv.snapshot, bOtherEnv.conversation.request, {
      obligations: [obAUnseg, { ...obB, request: reqB, beneficiary: { ...originalTarget, recipientKey: "P2" } }],
      evidence: [bOtherEnv.conversation.request, evidenceOf(deliveryFact)],
      changes: [{
        obligationId: "ob-2",
        request: reqB,
        purpose: "notify_b_test",
        proposal: "notify",
        evidence: [evidenceOf(bToTest)],
      }],
    });
    const cUnsegA: Conversation = {
      ...bOtherEnv.conversation,
      facts: [...bOtherEnv.conversation.facts, ciTestB, bToTest],
    };
    expect(planReply(bOtherEnv.snapshot, dOtherRecipient, cUnsegA).status).toBe("draft");

    // 2. 若主脑错误引用归属 ob-2 的“B 已部署到 TEST”宣称 ob-1（A 到 DEV）已通知 -> 必须拦住返回 clarify
    const bogusNotified = makeDecision(bOtherEnv.snapshot, segA, {
      obligations: [{ ...obA, progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(bToTest)] }, obB],
      nextKind: "close",
      evidence: [segA, evidenceOf(deliveryFact), evidenceOf(bToTest)],
    });
    expect(planReply(bOtherEnv.snapshot, bogusNotified, cForA)).toMatchObject({ status: "clarify" });

    // 3. 主人已跨会话明确通知 A 到 DEV，只是附带“稍后发你验收报告” -> 旧稿必须失效 stale，主脑明确 notify 后可 skip
    for (const text of [
      `A 已部署到 DEV，版本是 ${sample.m}，稍后发你验收报告`,
      "A 已部署到 DEV，晚点发你测试报告",
    ]) {
      const bWithReport = buildBaseline();
      const noticeWithFollowup = makeChat({ nativeId: "e-a-report", chatKey: "C2", text });
      bWithReport.conversation.facts = [...bWithReport.conversation.facts, noticeWithFollowup];
      expect(planReply(bWithReport.snapshot, bWithReport.decision, bWithReport.conversation).status, text).toBe("stale");

      const notifiedDecision = makeDecision(bWithReport.snapshot, bWithReport.conversation.request, {
        obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(noticeWithFollowup)] },
        nextKind: "close",
        evidence: [bWithReport.conversation.request, evidenceOf(deliveryFact), evidenceOf(noticeWithFollowup)],
        changes: [{
          obligationId: "ob-1",
          request: bWithReport.conversation.request,
          purpose: "owner_notified_dev",
          proposal: "notify",
          evidence: [evidenceOf(noticeWithFollowup)],
        }],
      });
      expect(planReply(bWithReport.snapshot, notifiedDecision, bWithReport.conversation).status, `skip:${text}`).toBe("skip");
    }
  });

  test("③ 主人要求改措辞后再发、或原请求人催回复，均不能作为免回依据 skip", () => {
    const b1 = buildBaseline();
    const reviseWordings = makeChat({ nativeId: "e-revise", text: "改下措辞再发，语气柔和一点" });
    const c1: Conversation = { ...b1.conversation, facts: [...b1.conversation.facts, reviseWordings], draft: undefined };
    const d1 = makeDecision(b1.snapshot, c1.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(reviseWordings)] },
      nextKind: "close",
      evidence: [c1.request, evidenceOf(reviseWordings)],
    });
    expect(planReply(b1.snapshot, d1, c1)).toMatchObject({ status: "clarify" });

    const b2 = buildBaseline();
    const requesterNudge = makeChat({
      nativeId: "e-p1-nudge",
      chatKey: "C1",
      actorKey: "P1",
      recipientKey: "owner-1",
      direction: "incoming",
      origin: "other",
      text: "部署好了吗？麻烦回复一下",
    });
    const c2: Conversation = { ...b2.conversation, facts: [...b2.conversation.facts, requesterNudge], draft: undefined };
    const d2 = makeDecision(b2.snapshot, c2.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(requesterNudge)] },
      nextKind: "close",
      evidence: [c2.request, evidenceOf(requesterNudge)],
    });
    expect(planReply(b2.snapshot, d2, c2)).toMatchObject({ status: "clarify" });
  });

  test("④ 同版同地址的交付前确认 sent 或另一责任 sent 不能抵销结果通知，保留真正同一通知防重", () => {
    const makeSentReceipt = (nativeId: string, actionRef: string, occurredAt: number): Fact => ({
      v,
      ...channel,
      kind: "receipt",
      nativeId,
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt,
      receivedAt: occurredAt,
      ref: "fake-dws:" + nativeId,
      rev: 1,
      actionRef,
      target: { ...originalTarget },
      state: "sent",
    });

    // 1. 交付前（11:37）发出的确认收到回执不能抵销 11:58 交付后的结果通知
    const bPre = buildBaseline();
    const preDeliveryAckReceipt = makeSentReceipt("rcpt-pre", "action:ack:1", deliveryFact.occurredAt - 60_000);
    bPre.conversation.facts = [...bPre.conversation.facts, preDeliveryAckReceipt];
    expect(planReply(bPre.snapshot, bPre.decision, bPre.conversation).status).toBe("draft");

    // 2. 同版同地址另一责任（ob-2: B 到 TEST）的 sent 回执不能抵销 ob-1（A 到 DEV）
    const bOtherOb = buildBaseline();
    const seg1 = { ...bOtherOb.conversation.request, segmentId: "s1" };
    const seg2 = { ...bOtherOb.conversation.request, segmentId: "s2" };
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b",
      attemptRef: "fixture:attempt:b",
      environment: "TEST",
      commit: "cccccccccccccccccccccccccccccccccccccccc",
      servedVersion: "cccccccccccccccccccccccccccccccccccccccc",
      ref: "fake-ci:ci-b",
    };
    const rcptOb2 = makeSentReceipt("rcpt-ob2", "action:send:ob2", failedDraftFact.occurredAt + 5_000);
    const ob1: Obligation = makeObligation(seg1, { id: "ob-1", deliverableKey: "deploy:DEV:A", evidence: [evidenceOf(deliveryFact)] });
    const ob2: Obligation = makeObligation(seg2, {
      id: "ob-2",
      deliverableKey: "deploy:TEST:B",
      deliverable: "把 B 发到 TEST",
      progress: "notified",
      evidence: [evidenceOf(ciB), evidenceOf(rcptOb2)],
    });
    const dOtherOb = makeDecision(bOtherOb.snapshot, seg1, {
      obligations: [ob1, ob2],
      evidence: [seg1, evidenceOf(deliveryFact)],
    });
    const cOtherOb: Conversation = {
      ...bOtherOb.conversation,
      request: seg1,
      facts: [...bOtherOb.conversation.facts, ciB, rcptOb2],
    };
    // 另一责任 ob-2 的 sent 回执不会让 ob-1 误判 skip 或 reconcile；同目标多责任下因草稿缺绑定返回 clarify
    expect(planReply(bOtherOb.snapshot, dOtherOb, cOtherOb)).toMatchObject({ status: "clarify" });

    // 3. 真正绑定同一责任 ob-1 结果通知用途的交付后 sent 回执仍须防重返回 skip
    const rcptOb1 = makeSentReceipt("rcpt-ob1", "action:send:ob1", failedDraftFact.occurredAt + 8_000);
    const ob1WithSent: Obligation = { ...ob1, progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(rcptOb1)] };
    const dSameOb = makeDecision(bOtherOb.snapshot, seg1, {
      obligations: [ob1WithSent, ob2],
      evidence: [seg1, evidenceOf(deliveryFact), evidenceOf(rcptOb1)],
      changes: [{
        obligationId: "ob-1",
        request: seg1,
        purpose: "notify_dev_result_sent",
        proposal: "notify",
        evidence: [evidenceOf(rcptOb1)],
      }],
    });
    const cSameOb: Conversation = { ...cOtherOb, facts: [...cOtherOb.facts, rcptOb1] };
    expect(planReply(bOtherOb.snapshot, dSameOb, cSameOb)).toMatchObject({ status: "skip" });

    // 4. 多责任同会话存在未归属的交付后 sent 回执 -> 不盲跳过也不盲重发，返回 reconcile
    const rcptUnbound = makeSentReceipt("rcpt-unbound", "action:send:unbound", failedDraftFact.occurredAt + 9_000);
    const cUnbound: Conversation = { ...cOtherOb, facts: [...cOtherOb.facts, rcptUnbound] };
    expect(planReply(bOtherOb.snapshot, dOtherOb, cUnbound)).toMatchObject({ status: "reconcile" });
  });

  test("⑤ 严格匹配 segmentId：禁止 s1 的决定套用到 s2，且 s1 的变更不串到 s2", () => {
    const b = buildBaseline();
    const seg1 = { ...b.conversation.request, segmentId: "s1" };
    const seg2 = { ...b.conversation.request, segmentId: "s2" };
    const ob1 = makeObligation(seg1, { id: "ob-1" });

    // 1. 决定里只有 s1 的责任，却拿 s2 来调用 planReply（即便 judgment.evidence 含原消息）-> clarify
    const dOnlyS1 = makeDecision(b.snapshot, seg1, {
      obligations: [ob1],
      evidence: [b.conversation.request, seg1, evidenceOf(deliveryFact)],
      changes: [{ obligationId: "ob-1", request: seg1, purpose: "reply", proposal: "deliver", evidence: [evidenceOf(deliveryFact)] }],
    });
    const cForS2: Conversation = { ...b.conversation, request: seg2 };
    expect(planReply(b.snapshot, dOnlyS1, cForS2)).toMatchObject({ status: "clarify" });

    // 2. 决定无责任但 changes 仅针对 s1，不能套用给 s2 -> clarify
    const dNoObOnlyS1 = makeDecision(b.snapshot, seg1, {
      obligations: [],
      evidence: [seg1, evidenceOf(deliveryFact)],
      changes: [{ request: seg1, purpose: "reply", proposal: "deliver", evidence: [evidenceOf(deliveryFact)] }],
    });
    expect(planReply(b.snapshot, dNoObOnlyS1, cForS2)).toMatchObject({ status: "clarify" });

    // 3. 原消息有 segments 且不包含 s3 -> clarify
    const bSegMissing = buildBaseline();
    const seg3 = { ...bSegMissing.conversation.request, segmentId: "s3" };
    bSegMissing.conversation.facts = bSegMissing.conversation.facts.map(f =>
      f.nativeId === reqFact.nativeId && f.kind === "chat"
        ? { ...f, segments: [{ id: "s1", text: "发 A 到 DEV" }, { id: "s2", text: "发 B 到 TEST" }] }
        : f);
    const dSeg3 = makeDecision(bSegMissing.snapshot, seg3, {
      obligations: [makeObligation(seg3)],
      evidence: [seg3, evidenceOf(deliveryFact)],
    });
    const cSeg3: Conversation = { ...bSegMissing.conversation, request: seg3, draft: { ...bSegMissing.conversation.draft!, basis: basisOf(bSegMissing.snapshot) } };
    expect(planReply(bSegMissing.snapshot, dSeg3, cSeg3)).toMatchObject({ status: "clarify" });

    // 4. s1 已 notified、s2 仍 delivered 时，针对 s2 拟稿不受 s1 影响
    const bTwoSegs = buildBaseline();
    const s1 = { ...bTwoSegs.conversation.request, segmentId: "s1" };
    const s2 = { ...bTwoSegs.conversation.request, segmentId: "s2" };
    const s1Notice = makeChat({ nativeId: "e-s1-done", chatKey: "C2", text: "B 已部署到 TEST" });
    const ciS1: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-s1",
      attemptRef: "fixture:attempt:s1",
      environment: "TEST",
      commit: "dddddddddddddddddddddddddddddddddddddddd",
      servedVersion: "dddddddddddddddddddddddddddddddddddddddd",
      ref: "fake-ci:ci-s1",
    };
    const obS1 = makeObligation(s1, { id: "ob-s1", deliverableKey: "deploy:TEST:B", progress: "notified", evidence: [evidenceOf(ciS1), evidenceOf(s1Notice)] });
    const obS2 = makeObligation(s2, { id: "ob-s2", deliverableKey: "deploy:DEV:A", progress: "delivered", evidence: [evidenceOf(deliveryFact)] });
    const dForS2 = makeDecision(bTwoSegs.snapshot, s2, {
      obligations: [obS1, obS2],
      evidence: [s2, evidenceOf(deliveryFact)],
      changes: [{ obligationId: "ob-s1", request: s1, purpose: "notify", proposal: "notify", evidence: [evidenceOf(s1Notice)] }],
    });
    const cTwoSegs: Conversation = {
      ...bTwoSegs.conversation,
      request: s2,
      facts: [...bTwoSegs.conversation.facts, ciS1, s1Notice],
    };
    // s1 已 notified 不会串染 s2 为 skip/stale；B0 草稿缺分句绑定，即便仅余 s2 单责任仍须先 clarify
    expect(planReply(bTwoSegs.snapshot, dForS2, cTwoSegs)).toMatchObject({ status: "clarify" });
    const dSingleS2 = makeDecision(bTwoSegs.snapshot, s2, {
      obligations: [obS2],
      evidence: [s2, evidenceOf(deliveryFact)],
      changes: [{ obligationId: "ob-s1", request: s1, purpose: "notify", proposal: "notify", evidence: [evidenceOf(s1Notice)] }],
    });
    expect(planReply(bTwoSegs.snapshot, dSingleS2, cTwoSegs)).toMatchObject({ status: "clarify" });
  });
});
