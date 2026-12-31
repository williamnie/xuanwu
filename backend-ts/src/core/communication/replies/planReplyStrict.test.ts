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

describe("planReply — 二轮复核反例（零关键词推断与逐责任核验）", () => {
  test("B 到 DEV 不能抵销 A 到 DEV（同请求多责任归属隔离），未归属的交付后主人发言不得猜通知或放行旧稿", () => {
    const b = buildBaseline();
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-dev",
      attemptRef: "fixture:attempt:b-dev",
      environment: "DEV",
      commit: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      servedVersion: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      ref: "fake-ci:ci-b-dev",
    };
    const bToDev = makeChat({
      nativeId: "e-b-dev",
      chatKey: "C2",
      text: "B 已部署到 DEV，麻烦看下",
    });
    const obA: Obligation = makeObligation(b.conversation.request, {
      id: "ob-a",
      deliverableKey: "deploy:DEV:A",
      deliverable: "把 A 部署到 DEV",
      progress: "delivered",
      evidence: [evidenceOf(deliveryFact)],
    });
    const obB: Obligation = makeObligation(b.conversation.request, {
      id: "ob-b",
      deliverableKey: "deploy:DEV:B",
      deliverable: "把 B 部署到 DEV",
      progress: "notified",
      evidence: [evidenceOf(ciB), evidenceOf(bToDev)],
    });

    // 1. 主脑已将“B 已部署到 DEV”归属到 ob-b，ob-a 仍未通知 -> 必须放行 ob-a 的草稿，不能被 B 到 DEV 抵销
    const dForA = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [obA, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact)],
      changes: [{
        obligationId: "ob-b",
        request: b.conversation.request,
        purpose: "notify_b_dev",
        proposal: "notify",
        evidence: [evidenceOf(bToDev)],
      }],
    });
    const cWithB: Conversation = {
      ...b.conversation,
      facts: [...b.conversation.facts, ciB, bToDev],
    };
    expect(planReply(b.snapshot, dForA, cWithB).status).toBe("draft");

    // 2. 若未归属到任何责任（也无主脑判断），交付后主人发言归属不清 -> 保留未决，不放行旧稿也不猜 skip
    const bUnbound = buildBaseline();
    bUnbound.conversation.facts = [...bUnbound.conversation.facts, bToDev];
    const unboundPlan = planReply(bUnbound.snapshot, bUnbound.decision, bUnbound.conversation);
    expect(unboundPlan.status).not.toBe("draft");
    expect(unboundPlan.status).not.toBe("skip");
  });

  test("A 已到 DEV 且附带稍后发 DEV 报告：旧稿必须拦住，不能重复拟稿；主脑明确判定已通知后可 skip", () => {
    const b = buildBaseline();
    const noticeWithDevReport = makeChat({
      nativeId: "e-a-dev-report",
      chatKey: "C2",
      text: "A 已部署到 DEV，稍后发 DEV 报告",
    });
    b.conversation.facts = [...b.conversation.facts, noticeWithDevReport];

    // 1. 决定仍试图发旧草稿 -> 必须拦住（stale），不能重复拟稿
    expect(planReply(b.snapshot, b.decision, b.conversation)).toMatchObject({ status: "stale" });

    // 2. 主脑明确以 proposal=notify 绑定本责任和该通知 -> 可 skip
    const dNotified = makeDecision(b.snapshot, b.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(noticeWithDevReport)] },
      nextKind: "close",
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(noticeWithDevReport)],
      changes: [{
        obligationId: "ob-1",
        request: b.conversation.request,
        purpose: "owner_notified_dev_result",
        proposal: "notify",
        evidence: [evidenceOf(noticeWithDevReport)],
      }],
    });
    expect(planReply(b.snapshot, dNotified, b.conversation)).toMatchObject({ status: "skip" });
  });

  test("“取消这份草稿，换个说法”与“尽快回复，我要当面汇报”均不能免回 skip", () => {
    // 1. 主人取消当前草稿但要求换说法 -> 不能算免回
    const b1 = buildBaseline();
    const cancelDraftReword = makeChat({ nativeId: "e-cancel-draft", text: "取消这份草稿，换个说法" });
    const c1: Conversation = { ...b1.conversation, facts: [...b1.conversation.facts, cancelDraftReword], draft: undefined };
    const d1 = makeDecision(b1.snapshot, c1.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(cancelDraftReword)] },
      nextKind: "close",
      evidence: [c1.request, evidenceOf(cancelDraftReword)],
    });
    expect(planReply(b1.snapshot, d1, c1)).toMatchObject({ status: "clarify" });

    // 2. 请求人催回复以便当面汇报 -> 不能算免回
    const b2 = buildBaseline();
    const nudgeForInPerson = makeChat({
      nativeId: "e-nudge-inperson",
      chatKey: "C1",
      actorKey: "P1",
      recipientKey: "owner-1",
      direction: "incoming",
      origin: "other",
      text: "尽快回复，我要当面汇报",
    });
    const c2: Conversation = { ...b2.conversation, facts: [...b2.conversation.facts, nudgeForInPerson], draft: undefined };
    const d2 = makeDecision(b2.snapshot, c2.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(nudgeForInPerson)] },
      nextKind: "close",
      evidence: [c2.request, evidenceOf(nudgeForInPerson)],
    });
    expect(planReply(b2.snapshot, d2, c2)).toMatchObject({ status: "clarify" });
  });

  test("同请求下 B 的 sent 回执不可抵销 A 的结果通知；仅当本请求所有责任均已发送才 skip", () => {
    const b = buildBaseline();
    const makeSent = (nativeId: string, actionRef: string, occurredAt: number): Fact => ({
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
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-same-req",
      attemptRef: "fixture:attempt:b-same-req",
      environment: "DEV",
      commit: "ffffffffffffffffffffffffffffffffffffffff",
      servedVersion: "ffffffffffffffffffffffffffffffffffffffff",
      ref: "fake-ci:ci-b-same-req",
    };
    const rcptB = makeSent("rcpt-b", "action:send:b", failedDraftFact.occurredAt + 5_000);
    const obA = makeObligation(b.conversation.request, {
      id: "ob-a",
      deliverableKey: "deploy:DEV:A",
      progress: "delivered",
      evidence: [evidenceOf(deliveryFact)],
    });
    const obB = makeObligation(b.conversation.request, {
      id: "ob-b",
      deliverableKey: "deploy:DEV:B",
      progress: "notified",
      evidence: [evidenceOf(ciB), evidenceOf(rcptB)],
    });
    const dOnlyBSent = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [obA, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact)],
    });
    const cOnlyBSent: Conversation = { ...b.conversation, facts: [...b.conversation.facts, ciB, rcptB] };
    expect(planReply(b.snapshot, dOnlyBSent, cOnlyBSent).status).toBe("draft");

    // 当 A 也有自己的交付后 sent 回执时，才返回 skip 防重
    const rcptA = makeSent("rcpt-a", "action:send:a", failedDraftFact.occurredAt + 9_000);
    const obASent: Obligation = { ...obA, evidence: [evidenceOf(deliveryFact), evidenceOf(rcptA)] };
    const dBothSent = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [obASent, obB],
      evidence: [b.conversation.request, evidenceOf(deliveryFact)],
    });
    const cBothSent: Conversation = { ...cOnlyBSent, facts: [...cOnlyBSent.facts, rcptA] };
    expect(planReply(b.snapshot, dBothSent, cBothSent)).toMatchObject({ status: "skip" });
  });

  test("无责任时 changes 只覆盖 s1，即便 judgment.evidence 含 s2 或通用证据也不能给 s2 套稿", () => {
    const b = buildBaseline();
    const s1 = { ...b.conversation.request, segmentId: "s1" };
    const s2 = { ...b.conversation.request, segmentId: "s2" };
    const d = makeDecision(b.snapshot, s1, {
      obligations: [],
      evidence: [b.conversation.request, s1, s2, evidenceOf(deliveryFact)],
      changes: [{ request: s1, purpose: "deliver_s1", proposal: "deliver", evidence: [evidenceOf(deliveryFact)] }],
    });
    const cForS2: Conversation = { ...b.conversation, request: s2 };
    expect(planReply(b.snapshot, d, cForS2)).toMatchObject({ status: "clarify" });
  });

  test("旧失败迟到与别项同环境失败不推翻本项成功，真实修订反转仍拦住旧成功稿", () => {
    // 1. 旧失败迟到（occurredAt 早于 ci1，receivedAt 晚于 ci1）-> 不推翻 ci1 成功，放行 draft
    const bLateFail = buildBaseline();
    const lateOldFail: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-old-fail",
      attemptRef: "fixture:attempt:0",
      state: "failed",
      servedVersion: null,
      occurredAt: deliveryFact.occurredAt - 120_000,
      receivedAt: deliveryFact.receivedAt + 30_000,
      ref: "fake-ci:ci-old-fail",
    };
    bLateFail.conversation.facts = [...bLateFail.conversation.facts, lateOldFail];
    expect(planReply(bLateFail.snapshot, bLateFail.decision, bLateFail.conversation).status).toBe("draft");

    // 2. 别项同环境失败（不同 attemptRef、未归属本责任，即使 occurredAt 晚于 ci1）-> 不推翻本项成功，放行 draft
    const bOtherFail = buildBaseline();
    const otherItemDevFail: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-other-item-dev",
      attemptRef: "fixture:attempt:other-item",
      environment: "DEV",
      state: "failed",
      servedVersion: null,
      occurredAt: deliveryFact.occurredAt + 20_000,
      receivedAt: deliveryFact.receivedAt + 20_000,
      ref: "fake-ci:ci-other-item-dev",
    };
    bOtherFail.conversation.facts = [...bOtherFail.conversation.facts, otherItemDevFail];
    expect(planReply(bOtherFail.snapshot, bOtherFail.decision, bOtherFail.conversation).status).toBe("draft");

    // 3. 同一交付记录发生真实修订反转（succeeded -> failed/pending）-> 仍须拦住旧成功稿返回 stale
    for (const nextState of ["failed", "pending"] as const) {
      const bRev = buildBaseline();
      const reversed: DeliveryFact = {
        ...deliveryFact,
        revision: "2",
        state: nextState,
        servedVersion: null,
        receivedAt: deliveryFact.receivedAt + 10_000,
      };
      bRev.conversation.facts = [...bRev.conversation.facts, reversed];
      expect(planReply(bRev.snapshot, bRev.decision, bRev.conversation).status, nextState).toBe("stale");
    }
  });
});
