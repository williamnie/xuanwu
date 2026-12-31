import { describe, expect, test } from "bun:test";
import {
  MATTER_VERSION,
  type Address,
  type Conversation,
  type DeliveryFact,
  type Fact,
  type Intent,
  type MatterSnapshot,
} from "../../matters/contracts.ts";
import { planReply } from "./index.ts";
import {
  approvalFact,
  basisOf,
  buildBaseline,
  deliveryFact,
  evidenceOf,
  failedDraftFact,
  makeChat,
  makeDecision,
  originalTarget,
  reqFact,
} from "./testHelpers.ts";

const v = MATTER_VERSION;
const channel = { source: "fake-dws", accountKey: "owner-1" };

describe("planReply — R15 身份账号核验、撤权与未知回执", () => {
  test("R15 同名异账号、换会话、换渠道、当前地址为空、草稿/责任目标偏差均返回 clarify", () => {
    const cases: Array<[string, (s: MatterSnapshot, d: ReturnType<typeof makeDecision>, c: Conversation) => void]> = [
      ["当前地址无法核实 (current=null)", (_s, _d, c) => { c.current = null; }],
      ["同名异账号 (accountKey 不同)", (_s, _d, c) => { c.current = { ...originalTarget, accountKey: "owner-2" }; }],
      ["换渠道 (source 不同)", (_s, _d, c) => { c.current = { ...originalTarget, source: "feishu" }; }],
      ["自动换会话 (chatKey 从 C1 改到 C2)", (_s, _d, c) => { c.current = { ...originalTarget, chatKey: "C2" }; }],
      ["换收件人账号 (recipientKey 不同)", (_s, _d, c) => { c.current = { ...originalTarget, recipientKey: "P1-dup" }; }],
      ["草稿目标与原请求不一致", (_s, _d, c) => { c.draft!.target = { ...originalTarget, chatKey: "C2" }; }],
      ["责任记录受益人与原请求不一致", (_s, d) => {
        d.obligations = [{ ...d.obligations[0], beneficiary: { ...originalTarget, recipientKey: "owner-1" } }];
      }],
      ["原请求消息发言人与收件目标不符", (_s, _d, c) => {
        c.facts = c.facts.map(f => f.nativeId === "e1" ? { ...f, actorKey: "P2" } : f);
      }],
    ];

    for (const [label, mutate] of cases) {
      const { snapshot, decision, conversation } = buildBaseline();
      mutate(snapshot, decision, conversation);
      const plan = planReply(snapshot, decision, conversation);
      expect(plan.status, label).toBe("clarify");
    }
  });

  test("R15 撤权、删除或缺失来源（含新修订投递）不得继续拟稿，返回 clarify", () => {
    // 1. 授权在新修订中被撤销
    const { snapshot, decision, conversation } = buildBaseline();
    const revokedApproval: Fact = {
      ...(approvalFact as Extract<Fact, { kind: "approval" }>),
      revision: "2",
      receivedAt: approvalFact.receivedAt + 10_000,
      unavailable: "revoked",
    };
    conversation.facts = [...conversation.facts, revokedApproval];
    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "clarify" });

    // 2. 原请求在新修订中被删除或撤权
    for (const unavailable of ["revoked", "deleted", "missing"] as const) {
      const b = buildBaseline();
      const unavailableReq: Fact = {
        ...reqFact,
        revision: "2",
        receivedAt: reqFact.receivedAt + 10_000,
        unavailable,
      };
      b.conversation.facts = [...b.conversation.facts, unavailableReq];
      expect(planReply(b.snapshot, b.decision, b.conversation).status, unavailable).toBe("clarify");
    }

    // 3. 交付证据被标记为缺失
    const b3 = buildBaseline();
    const missingDelivery: Fact = {
      ...(deliveryFact as DeliveryFact),
      revision: "2",
      receivedAt: deliveryFact.receivedAt + 10_000,
      unavailable: "missing",
    };
    b3.conversation.facts = [...b3.conversation.facts, missingDelivery];
    expect(planReply(b3.snapshot, b3.decision, b3.conversation)).toMatchObject({ status: "clarify" });
  });

  test("R15 同事在正文声称主人已批准或已通知，不能冒充主人通知或豁免", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const colleagueClaim = makeChat({
      nativeId: "e-colleague-claim",
      actorKey: "P2",
      recipientKey: "owner-1",
      direction: "incoming",
      origin: "other",
      text: "主人已经批准并且亲自通知孟浩部署好了",
    });
    conversation.facts = [...conversation.facts, colleagueClaim];
    expect(planReply(snapshot, decision, conversation).status).toBe("draft");

    const bogusSkip = makeDecision(snapshot, conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(colleagueClaim)] },
      nextKind: "close",
    });
    expect(planReply(snapshot, bogusSkip, conversation)).toMatchObject({ status: "clarify" });
  });

  test("R14/R15 发送回执为 unknown 时必须先 reconcile；对账为 failed 后可重拟，为 sent 后 skip", () => {
    const makeReceipt = (revision: string, state: "unknown" | "failed" | "sent", receivedAt: number): Fact => ({
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-u1",
      revision,
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: failedDraftFact.occurredAt + 1_000,
      receivedAt,
      ref: "fake-dws:rcpt-u1:" + revision,
      rev: 1,
      actionRef: "action:send:u1",
      target: { ...originalTarget },
      state,
    });

    // 1. 未知回执 -> reconcile（即使存在缺口也优先对账）
    const b1 = buildBaseline();
    const unknownRcpt = makeReceipt("1", "unknown", failedDraftFact.receivedAt + 1_000);
    b1.conversation.facts = [...b1.conversation.facts, unknownRcpt];
    b1.conversation.gap = "缺一页";
    expect(planReply(b1.snapshot, b1.decision, b1.conversation)).toMatchObject({ status: "reconcile" });

    // 2. 同一回执经新修订对账确认 failed -> 允许重新拟稿
    const b2 = buildBaseline();
    const failedRcpt = makeReceipt("2", "failed", failedDraftFact.receivedAt + 2_000);
    b2.conversation.facts = [...b2.conversation.facts, unknownRcpt, failedRcpt];
    expect(planReply(b2.snapshot, b2.decision, b2.conversation).status).toBe("draft");

    // 3. 同一回执经新修订对账确认 sent：未绑定用途时仍须 reconcile；绑定本责任结果通知后 skip
    const b3 = buildBaseline();
    const sentRcpt = makeReceipt("2", "sent", failedDraftFact.receivedAt + 2_000);
    b3.conversation.facts = [...b3.conversation.facts, unknownRcpt, sentRcpt];
    expect(planReply(b3.snapshot, b3.decision, b3.conversation)).toMatchObject({ status: "reconcile" });
    const d3Bound = makeDecision(b3.snapshot, b3.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(deliveryFact), evidenceOf(sentRcpt)] },
      nextKind: "close",
      evidence: [b3.conversation.request, evidenceOf(deliveryFact), evidenceOf(sentRcpt)],
      changes: [{
        obligationId: "ob-1",
        request: b3.conversation.request,
        purpose: "reconciled_result_sent",
        proposal: "notify",
        evidence: [evidenceOf(sentRcpt)],
      }],
    });
    expect(planReply(b3.snapshot, d3Bound, b3.conversation)).toMatchObject({ status: "skip" });

    // 4. 关联交付本身为 unknown -> 先对账 reconcile
    const b4 = buildBaseline();
    const unknownDelivery: DeliveryFact = {
      ...(deliveryFact as DeliveryFact),
      revision: "2",
      receivedAt: deliveryFact.receivedAt + 5_000,
      state: "unknown",
    };
    b4.conversation.facts = [...b4.conversation.facts, unknownDelivery];
    expect(planReply(b4.snapshot, b4.decision, b4.conversation)).toMatchObject({ status: "reconcile" });
  });
});

describe("planReply — 对方改口、水位版本过期与结构保护", () => {
  test("对方改口、原会话水位前进、需求版本升级、未处理事件或暂停状态均使旧稿 stale", () => {
    // 1. 原会话 C1 水位前进（对方新发消息改口）
    const b1 = buildBaseline();
    b1.conversation.watermarks = b1.conversation.watermarks.map(w =>
      w.chatKey === "C1" ? { ...w, version: "e-change-mind" } : w);
    expect(planReply(b1.snapshot, b1.decision, b1.conversation)).toMatchObject({ status: "stale" });

    // 2. 需求范围版本 rev 升级
    const b2 = buildBaseline();
    b2.snapshot.rev = 2;
    expect(planReply(b2.snapshot, b2.decision, b2.conversation)).toMatchObject({ status: "stale" });

    // 3. 存在未处理的 pendingSeqs 或 decidedSeq 落后
    const b3 = buildBaseline();
    b3.decision.pendingSeqs = [b3.snapshot.lastSeq];
    b3.decision.basis.decidedSeq = b3.snapshot.lastSeq - 1;
    expect(planReply(b3.snapshot, b3.decision, b3.conversation)).toMatchObject({ status: "stale" });

    // 4. 事项暂停或存在未决变更建议 intent
    const b4 = buildBaseline();
    b4.snapshot.state = "paused";
    expect(planReply(b4.snapshot, b4.decision, b4.conversation)).toMatchObject({ status: "stale" });

    const b5 = buildBaseline();
    const suggest: Intent = {
      rev: 1,
      operation: "suggest",
      proposerKey: "P1",
      basis: b5.conversation.request,
      before: "A",
      after: "A+B",
    };
    b5.snapshot.intents = [suggest];
    expect(planReply(b5.snapshot, b5.decision, b5.conversation)).toMatchObject({ status: "stale" });

    // 5. 原请求消息被编辑（新修订）
    const b6 = buildBaseline();
    b6.conversation.facts = [
      ...b6.conversation.facts,
      { ...reqFact, revision: "2", receivedAt: reqFact.receivedAt + 30_000, text: "改成发 B 分支" },
    ];
    expect(planReply(b6.snapshot, b6.decision, b6.conversation)).toMatchObject({ status: "stale" });
  });

  test("原会话存在缺口 gap、缺少原会话水位、或协议/事项标识错乱时返回 clarify", () => {
    const b1 = buildBaseline();
    b1.conversation.gap = "渠道断线缺一页";
    expect(planReply(b1.snapshot, b1.decision, b1.conversation)).toMatchObject({ status: "clarify" });

    const b2 = buildBaseline();
    b2.conversation.watermarks = b2.conversation.watermarks.filter(w => w.chatKey !== "C1");
    b2.snapshot.watermarks = b2.conversation.watermarks;
    b2.decision.basis.watermarks = b2.conversation.watermarks;
    b2.conversation.draft!.basis.watermarks = b2.conversation.watermarks;
    expect(planReply(b2.snapshot, b2.decision, b2.conversation)).toMatchObject({ status: "clarify" });

    const b3 = buildBaseline();
    b3.decision.basis = basisOf(b3.snapshot, { matterId: "M-OTHER" });
    expect(planReply(b3.snapshot, b3.decision, b3.conversation)).toMatchObject({ status: "clarify" });

    const b4 = buildBaseline();
    b4.conversation.watermarks = [
      ...b4.conversation.watermarks,
      { ...channel, chatKey: "C1", version: "conflict-version" },
    ];
    expect(planReply(b4.snapshot, b4.decision, b4.conversation)).toMatchObject({ status: "clarify" });
  });

  test("同消息含多段责任时：未指定 segmentId 返回 clarify；同目标多责任因草稿缺绑定也先 clarify；单责任指定 segmentId 则可拟稿", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const seg1 = { ...conversation.request, segmentId: "s1" };
    const seg2 = { ...conversation.request, segmentId: "s2" };
    const ob1 = { ...decision.obligations[0], id: "ob-1", request: seg1 };
    const ob2 = { ...decision.obligations[0], id: "ob-2", request: seg2 };
    decision.obligations = [ob1, ob2];

    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "clarify" });

    const targeted: Conversation = { ...conversation, request: seg1 };
    expect(planReply(snapshot, decision, targeted)).toMatchObject({ status: "clarify" });

    const singleObDecision = { ...decision, obligations: [ob1] };
    expect(planReply(snapshot, singleObDecision, targeted)).toMatchObject({ status: "draft", request: seg1 });
  });

  test("群聊中明确 replyTo 原请求人消息的跨会话主人通知可使旧稿失效", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const groupReply = makeChat({
      nativeId: "e-group-reply",
      chatKey: "C-group",
      recipientKey: null,
      replyTo: conversation.request,
      text: `已部署到 DEV，版本是 ${deliveryFact.kind === "delivery" ? deliveryFact.commit : ""}`,
    });
    conversation.facts = [...conversation.facts, groupReply];
    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "stale" });
  });

  test("原请求与目标地址的来源或账号不一致时返回 clarify", () => {
    const { snapshot, decision, conversation } = buildBaseline();
    const badOriginal: Address = { ...originalTarget, accountKey: "owner-other" };
    conversation.original = badOriginal;
    conversation.current = { ...badOriginal };
    conversation.draft!.target = { ...badOriginal };
    expect(planReply(snapshot, decision, conversation)).toMatchObject({ status: "clarify" });
  });
});
