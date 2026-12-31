import { describe, expect, test } from "bun:test";
import { mengHaoAt } from "../../exam/mengHao.ts";
import {
  type Conversation,
  type DeliveryFact,
  type Fact,
  type MatterSnapshot,
} from "../../matters/contracts.ts";
import { planReply } from "./index.ts";
import {
  ackFact,
  basisOf,
  buildBaseline,
  channel,
  deliveryFact,
  evidenceOf,
  failedDraftFact,
  makeChat,
  makeDecision,
  originalTarget,
  ownerNotifyFact,
  sample,
  thanksFact,
  v,
} from "./testHelpers.ts";

describe("planReply — R01 主线与正确对象拟稿", () => {
  test("R01 孟浩 11:58:36 拟稿失败后重拟，给原请求人返回一份可确认的草稿计划且不修改入参", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const before = structuredClone({ snapshot, decision, conversation });
    const plan = planReply(snapshot, decision, conversation);
    expect(plan).toEqual({
      status: "draft",
      target: originalTarget,
      text: conversation.draft!.text,
      basis: decision.basis,
      request: conversation.request,
    });
    expect({ snapshot, decision, conversation }).toEqual(before);
    if (plan.status === "draft") {
      plan.target.recipientKey = "mutated";
      expect(conversation.original.recipientKey).toBe("P1");
    }
  });

  test("R01 水位数组顺序不同但语义一致、以及不透明水位字符串均视为有效", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const opaqueWms = [
      { ...channel, chatKey: "C1", version: "wm-opaque-c1" },
      { ...channel, chatKey: "C2", version: "wm-opaque-c2" },
    ];
    snapshot.watermarks = opaqueWms;
    decision.basis.watermarks = [...opaqueWms].reverse();
    conversation.watermarks = opaqueWms;
    conversation.draft!.basis.watermarks = [...opaqueWms].reverse();

    const plan = planReply(snapshot, decision, conversation);
    expect(plan.status).toBe("draft");
  });

  test("R01 已有当前版本 sent 回执时略过重复发送，旧版本或发给别人的 sent 回执不拦新稿", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const sentForCurrent: Fact = {
      v,
      source: "fake-dws",
      accountKey: "owner-1",
      kind: "receipt",
      nativeId: "rcpt-1",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: failedDraftFact.occurredAt + 10_000,
      receivedAt: failedDraftFact.receivedAt + 10_000,
      ref: "fake-dws:rcpt-1",
      rev: 1,
      actionRef: "action:send:1",
      target: { ...originalTarget },
      state: "sent",
    };
    conversation.facts = [...conversation.facts, sentForCurrent];
    // 未绑定用途的交付后 sent 回执不能直接推定已通知，须先 reconcile
    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "reconcile" });
    // 明确绑定为本责任结果通知后，防重返回 skip
    const boundSentDecision = makeDecision(snapshot, conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(sentForCurrent)] },
      nextKind: "close",
      evidence: [conversation.request, evidenceOf(deliveryFact), evidenceOf(sentForCurrent)],
      changes: [{
        obligationId: "ob-1",
        request: conversation.request,
        purpose: "result_notification_sent",
        proposal: "notify",
        evidence: [evidenceOf(sentForCurrent)],
      }],
    });
    expect(planReply(snapshot, boundSentDecision, conversation)).toMatchObject({ status: "skip" });

    const sentToOther: Fact = { ...sentForCurrent, nativeId: "rcpt-2", target: { ...originalTarget, recipientKey: "P2" } };
    const { snapshot: s2, decision: d2, conversation: c2 } = buildBaseline();
    c2.facts = [...c2.facts, sentToOther];
    expect(planReply(s2, d2, c2).status).toBe("draft");

    const { snapshot: s3, decision: d3, conversation: c3 } = buildBaseline();
    s3.rev = 2;
    d3.basis.rev = 2;
    c3.draft!.basis.rev = 2;
    c3.facts = [...c3.facts, sentForCurrent];
    expect(planReply(s3, d3, c3).status).toBe("draft");
  });

  test("R01 缺少主脑候选正文或空白正文时不能伪造内容，返回 clarify", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const noDraft: Conversation = { ...conversation, draft: undefined };
    expect(planReply(snapshot, decision, noDraft)).toMatchObject({ status: "clarify" });

    const blankDraft: Conversation = {
      ...conversation,
      draft: { ...conversation.draft!, text: "   \n\t  " },
    };
    expect(planReply(snapshot, decision, blankDraft)).toMatchObject({ status: "clarify" });
  });
});

describe("planReply — R03 跨会话通知、收到与版本时序判断", () => {
  test("R03 孟浩 13:51 主人跨会话在 C2 明确通知 P1 同一结果后，11:58 旧草稿失效返回 stale", () => {
    const before = buildBaseline(failedDraftFact.receivedAt);
    const after = mengHaoAt(sample, thanksFact.receivedAt);
    const plan = planReply(after.snapshot, before.decision, {
      ...after.conversation,
      draft: before.conversation.draft,
    });
    expect(plan).toMatchObject({ status: "stale" });
    if (plan.status === "stale") expect(plan.reason.length).toBeGreaterThan(0);
  });

  test("R03 即使水位和序号已同步到 13:51，主人已跨会话明确通知同一结果时仍拦住拟稿返回 stale", () => {
    const after = mengHaoAt(sample, thanksFact.receivedAt);
    const decision = makeDecision(after.snapshot, after.conversation.request);
    const conversation: Conversation = {
      ...after.conversation,
      draft: {
        text: "A 已经上 DEV 了",
        target: { ...originalTarget },
        basis: basisOf(after.snapshot),
      },
    };
    const plan = planReply(after.snapshot, decision, conversation);
    expect(plan).toMatchObject({ status: "stale" });
  });

  test("R03 主脑已结合 13:51 跨会话通知判定无需重复回复时，核实证据后返回 skip", () => {
    const after = mengHaoAt(sample, thanksFact.receivedAt);
    const notifyEv = evidenceOf(ownerNotifyFact);
    const decision = makeDecision(after.snapshot, after.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), notifyEv] },
      nextKind: "close",
      nextReason: "主人已在 C2 明确通知孟浩部署结果",
      evidence: [after.conversation.request, evidenceOf(deliveryFact), notifyEv],
      changes: [{
        obligationId: "ob-1",
        request: after.conversation.request,
        purpose: "owner_notified_dev_result",
        proposal: "notify",
        evidence: [notifyEv],
      }],
      missing: [],
      canClose: true,
    });
    expect(planReply(after.snapshot, decision, after.conversation)).toMatchObject({ status: "skip" });
  });

  test("R03 仅说“收到，晚点给你”不能抵销承诺（交付前与交付后都不行），妄判已通知则 clarify", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    expect(planReply(snapshot, decision, conversation).status).toBe("draft");

    // 交付后主人发消息且未归属时，不能盲放行旧稿；主脑明确归类为 respond 后允许继续拟稿
    const lateAck = makeChat({ nativeId: "e-late-ack", text: "收到，晚点发给你" });
    conversation.facts = [...conversation.facts, lateAck];
    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "stale" });

    const ackDecision = makeDecision(snapshot, conversation.request, {
      changes: [{
        obligationId: "ob-1",
        request: conversation.request,
        purpose: "ack_only",
        proposal: "respond",
        evidence: [evidenceOf(lateAck)],
      }],
    });
    expect(planReply(snapshot, ackDecision, conversation).status).toBe("draft");

    const bogusDecision = makeDecision(snapshot, conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(ackFact)] },
      nextKind: "close",
      evidence: [conversation.request, evidenceOf(ackFact)],
    });
    expect(planReply(snapshot, bogusDecision, conversation)).toMatchObject({ status: "clarify" });
  });

  test("R03 只告知别人 P2 或在群里无明确对象广播不能抵销对 P1 的承诺", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const toldP2 = makeChat({
      nativeId: "e-p2",
      chatKey: "C3",
      recipientKey: "P2",
      text: `A 已部署到 DEV，版本是 ${sample.m}`,
    });
    const groupBroadcast = makeChat({
      nativeId: "e-group-null",
      chatKey: "C4",
      recipientKey: null,
      text: `A 已部署到 DEV，版本是 ${sample.m}`,
    });
    conversation.facts = [...conversation.facts, toldP2, groupBroadcast];

    expect(planReply(snapshot, decision, conversation).status).toBe("draft");

    for (const badFact of [toldP2, groupBroadcast]) {
      const bogus = makeDecision(snapshot, conversation.request, {
        obligation: { progress: "notified", evidence: [evidenceOf(badFact)] },
        nextKind: "close",
        evidence: [conversation.request, evidenceOf(badFact)],
      });
      expect(planReply(snapshot, bogus, conversation)).toMatchObject({ status: "clarify" });
    }
  });

  test("R03 通知早于交付结果、或只提及旧版本提交不能抵销当前结果", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const beforeDelivery = makeChat({
      nativeId: "e-early",
      occurredAt: deliveryFact.occurredAt - 60_000,
      receivedAt: deliveryFact.occurredAt - 60_000,
      text: `A 已部署到 DEV，版本是 ${sample.m}`,
    });
    conversation.facts = [...conversation.facts, beforeDelivery];
    expect(planReply(snapshot, decision, conversation).status).toBe("draft");
    const earlyNotifyDecision = makeDecision(snapshot, conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(beforeDelivery)] },
      nextKind: "close",
    });
    expect(planReply(snapshot, earlyNotifyDecision, conversation)).toMatchObject({ status: "clarify" });

    const { snapshot: s2, decision: d2, conversation: c2 } = buildBaseline();
    const m2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const rev2Delivery: DeliveryFact = {
      ...(deliveryFact as DeliveryFact),
      nativeId: "ci2",
      rev: 2,
      attemptRef: "fixture:attempt:2",
      commit: m2,
      servedVersion: m2,
      occurredAt: deliveryFact.occurredAt + 300_000,
      receivedAt: deliveryFact.receivedAt + 300_000,
      ref: "fake-ci:ci2",
    };
    const oldVersionNotice = makeChat({
      nativeId: "e-old-ver",
      occurredAt: rev2Delivery.occurredAt + 30_000,
      receivedAt: rev2Delivery.receivedAt + 30_000,
      text: `A 已部署到 DEV，版本是 ${sample.m}`,
    });
    s2.rev = 2;
    d2.basis.rev = 2;
    c2.draft!.basis.rev = 2;
    c2.facts = [...c2.facts, rev2Delivery, oldVersionNotice];
    expect(planReply(s2, d2, c2).status).toBe("draft");

    const oldVerSkip = makeDecision(s2, c2.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(oldVersionNotice)] },
      nextKind: "close",
    });
    expect(planReply(s2, oldVerSkip, c2)).toMatchObject({ status: "clarify" });
  });
});

describe("planReply — R04 拒绝措辞与明确不用回分开", () => {
  test("R04 主人拒绝草稿措辞后：旧稿过期 stale、改稿后允许 draft、不能仅凭被拒当成无需回复", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const rejectedDraft: Fact = {
      ...(failedDraftFact as Extract<Fact, { kind: "draft" }>),
      nativeId: "draft-rejected-1",
      state: "rejected",
      occurredAt: failedDraftFact.occurredAt + 5_000,
      receivedAt: failedDraftFact.receivedAt + 5_000,
      ref: "fake-tool:draft-rejected-1",
    };
    const rejectedEv = evidenceOf(rejectedDraft);
    const nextSnapshot: MatterSnapshot = {
      ...snapshot,
      lastSeq: snapshot.lastSeq + 1,
      events: [...snapshot.events, { seq: snapshot.lastSeq + 1, evidence: rejectedEv, status: "pending" }],
    };

    const oldPlan = planReply(nextSnapshot, decision, {
      ...conversation,
      facts: [...conversation.facts, rejectedDraft],
    });
    expect(oldPlan).toMatchObject({ status: "stale" });

    const revisedDecision = makeDecision(nextSnapshot, conversation.request);
    const revisedConv: Conversation = {
      ...conversation,
      facts: [...conversation.facts, rejectedDraft],
      draft: {
        text: "官网 DEV 刚更新好了，横幅交互目前只用模拟数据测过，麻烦你看下。",
        target: { ...originalTarget },
        basis: basisOf(nextSnapshot),
      },
    };
    expect(planReply(nextSnapshot, revisedDecision, revisedConv)).toMatchObject({
      status: "draft",
      text: revisedConv.draft!.text,
    });

    const wrongWaive = makeDecision(nextSnapshot, conversation.request, {
      obligation: { progress: "waived", evidence: [rejectedEv] },
      nextKind: "close",
      evidence: [conversation.request, rejectedEv],
    });
    expect(planReply(nextSnapshot, wrongWaive, revisedConv)).toMatchObject({ status: "clarify" });
  });

  test("R04 主人明确不用回或原请求人已通过其他渠道获知时可 skip；第三人代说无效", () => {
    const { snapshot, conversation } = buildBaseline();

    const ownerWaive = makeChat({ nativeId: "e-owner-waive", text: "这件事不用回他了，我当面讲过" });
    const c1: Conversation = { ...conversation, facts: [...conversation.facts, ownerWaive], draft: undefined };
    const d1 = makeDecision(snapshot, c1.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(ownerWaive)] },
      nextKind: "close",
      evidence: [c1.request, evidenceOf(ownerWaive)],
      changes: [{
        obligationId: "ob-1",
        request: c1.request,
        purpose: "owner_waived_reply",
        proposal: "waive",
        evidence: [evidenceOf(ownerWaive)],
      }],
    });
    expect(planReply(snapshot, d1, c1)).toMatchObject({ status: "skip" });

    const requesterKnows = makeChat({
      nativeId: "e-p1-knows",
      actorKey: "P1",
      recipientKey: "owner-1",
      direction: "incoming",
      origin: "other",
      text: "我刚看到 DEV 已经更新了，不用专门回复了",
    });
    const c2: Conversation = { ...conversation, facts: [...conversation.facts, requesterKnows], draft: undefined };
    const d2 = makeDecision(snapshot, c2.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(requesterKnows)] },
      nextKind: "close",
      evidence: [c2.request, evidenceOf(requesterKnows)],
      changes: [{
        obligationId: "ob-1",
        request: c2.request,
        purpose: "requester_already_knows",
        proposal: "waive",
        evidence: [evidenceOf(requesterKnows)],
      }],
    });
    expect(planReply(snapshot, d2, c2)).toMatchObject({ status: "skip" });

    const thirdParty = makeChat({
      nativeId: "e-p2-waive",
      actorKey: "P2",
      recipientKey: "owner-1",
      direction: "incoming",
      origin: "other",
      text: "主人说不用回孟浩了",
    });
    const c3: Conversation = { ...conversation, facts: [...conversation.facts, thirdParty], draft: undefined };
    const d3 = makeDecision(snapshot, c3.request, {
      obligation: { progress: "waived", evidence: [evidenceOf(thirdParty)] },
      nextKind: "close",
      evidence: [c3.request, evidenceOf(thirdParty)],
    });
    expect(planReply(snapshot, d3, c3)).toMatchObject({ status: "clarify" });

    const emptyWaive = makeDecision(snapshot, c3.request, {
      obligation: { progress: "waived", evidence: [] },
      nextKind: "close",
      evidence: [c3.request],
    });
    expect(planReply(snapshot, emptyWaive, c3)).toMatchObject({ status: "clarify" });
  });
});
