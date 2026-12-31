import { describe, expect, test } from "bun:test";
import { mengHaoAt } from "../../exam/mengHao.ts";
import {
  type Conversation,
  type DeliveryFact,
  type Fact,
  type Obligation,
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
  makeObligation,
  originalTarget,
  ownerNotifyFact,
  sample,
  thanksFact,
  v,
} from "./testHelpers.ts";

describe("planReply — 深度边界反例（judgment交付基准、无责任deliver隔离、s1引用整条unknown、单责任分句切稿）", () => {
  test("1. 交付仅在 judgment.evidence 时不得退回请求时间把交付前确认或回执算作通知，须保持未决", () => {
    const b = buildBaseline();
    const preDeliveryChat = makeChat({
      nativeId: "e-pre-1137",
      chatKey: "C2",
      occurredAt: deliveryFact.occurredAt - 120_000,
      receivedAt: deliveryFact.receivedAt - 120_000,
      text: "收到，先跟你说一声",
    });
    const preDeliverySent: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-pre-1137",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: deliveryFact.occurredAt - 120_000,
      receivedAt: deliveryFact.receivedAt - 120_000,
      ref: "fake-dws:rcpt-pre-1137",
      rev: 1,
      actionRef: "action:send:pre-1137",
      target: { ...originalTarget },
      state: "sent",
    };

    // 1a. 交付 ci1 仅在 judgment.evidence（未绑定到 ob-1），不得退回 requestAt 把 11:37 确认算成已通知 skip
    const dPreChat = makeDecision(b.snapshot, b.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(preDeliveryChat)] },
      nextKind: "close",
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(preDeliveryChat)],
      changes: [{
        obligationId: "ob-1",
        request: b.conversation.request,
        purpose: "notify_result",
        proposal: "notify",
        evidence: [evidenceOf(preDeliveryChat)],
      }],
    });
    const cPreChat: Conversation = { ...b.conversation, facts: [...b.conversation.facts, preDeliveryChat] };
    expect(planReply(b.snapshot, dPreChat, cPreChat)).toMatchObject({ status: "clarify" });

    // 1b. 同理，交付 ci1 仅在 judgment.evidence 时，不得把交付前 11:37 sent 回执算作已通知 skip
    const dPreSent = makeDecision(b.snapshot, b.conversation.request, {
      obligation: { progress: "notified", evidence: [evidenceOf(preDeliverySent)] },
      nextKind: "close",
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(preDeliverySent)],
      changes: [{
        obligationId: "ob-1",
        request: b.conversation.request,
        purpose: "notify_result_sent",
        proposal: "notify",
        evidence: [evidenceOf(preDeliverySent)],
      }],
    });
    const cPreSent: Conversation = { ...b.conversation, facts: [...b.conversation.facts, preDeliverySent] };
    const preSentPlan = planReply(b.snapshot, dPreSent, cPreSent);
    expect(preSentPlan.status).not.toBe("skip");
    expect(preSentPlan.status).not.toBe("draft");
  });

  test("2. 无责任行但 deliver 明确 A 时，未归属 B 成功（含同环境不同尝试）不得覆盖 A 失败、推迟 A 基准或绕过 sent 对账", () => {
    const ciBDevOk: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-dev-ok-other-attempt",
      attemptRef: "fixture:attempt:b-other-dev",
      environment: "DEV",
      commit: "6666666666666666666666666666666666666666",
      servedVersion: "6666666666666666666666666666666666666666",
      state: "succeeded",
      occurredAt: deliveryFact.occurredAt + 120_000,
      receivedAt: deliveryFact.receivedAt + 120_000,
      ref: "fake-ci:ci-b-dev-ok",
    };

    // 2a. 无责任行、deliver 明确 A DEV 失败 + judgment.evidence 含未归属 B 同环境不同尝试成功 -> 不得覆盖 A 失败，须 stale
    const b1 = buildBaseline();
    const ciADevFail: DeliveryFact = { ...deliveryFact, state: "failed", servedVersion: null };
    const d1 = makeDecision(b1.snapshot, b1.conversation.request, {
      obligations: [],
      evidence: [b1.conversation.request, evidenceOf(ciADevFail), evidenceOf(ciBDevOk)],
      changes: [{
        request: b1.conversation.request,
        purpose: "deliver_a_dev",
        proposal: "deliver",
        evidence: [evidenceOf(ciADevFail)],
      }],
    });
    const c1: Conversation = {
      ...b1.conversation,
      facts: [...b1.conversation.facts.filter(f => f.nativeId !== "ci1"), ciADevFail, ciBDevOk],
    };
    expect(planReply(b1.snapshot, d1, c1)).toMatchObject({ status: "stale" });

    // 2b. 无责任行、deliver 明确 A 11:58 成功、11:59 已通知 A + judgment.evidence 含 12:00 未归属 B 成功 -> 不推迟基准，须 skip
    const b2 = buildBaseline();
    const noticeA = makeChat({
      nativeId: "e-no-ob-notify-a",
      chatKey: "C2",
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      text: "A 已部署到 DEV",
    });
    const d2 = makeDecision(b2.snapshot, b2.conversation.request, {
      obligations: [],
      nextKind: "close",
      evidence: [b2.conversation.request, evidenceOf(deliveryFact), evidenceOf(noticeA), evidenceOf(ciBDevOk)],
      changes: [
        {
          request: b2.conversation.request,
          purpose: "deliver_a_dev",
          proposal: "deliver",
          evidence: [evidenceOf(deliveryFact)],
        },
        {
          request: b2.conversation.request,
          purpose: "notify_a_dev",
          proposal: "notify",
          evidence: [evidenceOf(noticeA)],
        },
      ],
    });
    const c2: Conversation = { ...b2.conversation, facts: [...b2.conversation.facts, noticeA, ciBDevOk] };
    expect(planReply(b2.snapshot, d2, c2)).toMatchObject({ status: "skip" });

    // 2c. 无责任行、deliver 明确 A 11:58 成功、11:59 未绑定 sent + judgment.evidence 含 12:00 未归属 B 成功 -> 不绕过对账，须 reconcile
    const b3 = buildBaseline();
    const unboundSent: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-no-ob-1159",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      ref: "fake-dws:rcpt-no-ob-1159",
      rev: 1,
      actionRef: "action:send:no-ob-1159",
      target: { ...originalTarget },
      state: "sent",
    };
    const d3 = makeDecision(b3.snapshot, b3.conversation.request, {
      obligations: [],
      evidence: [b3.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciBDevOk)],
      changes: [{
        request: b3.conversation.request,
        purpose: "deliver_a_dev",
        proposal: "deliver",
        evidence: [evidenceOf(deliveryFact)],
      }],
    });
    const c3: Conversation = { ...b3.conversation, facts: [...b3.conversation.facts, unboundSent, ciBDevOk] };
    expect(planReply(b3.snapshot, d3, c3)).toMatchObject({ status: "reconcile" });
  });

  test("3. 整条 unknown 被 s1 普通责任证据引用后，对 s2 仍须 reconcile", () => {
    const b = buildBaseline();
    const seg1 = { ...b.conversation.request, segmentId: "s1" };
    const seg2 = { ...b.conversation.request, segmentId: "s2" };
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-s2-unk",
      attemptRef: "fixture:attempt:b-s2-unk",
      environment: "TEST",
      commit: "7777777777777777777777777777777777777777",
      servedVersion: "7777777777777777777777777777777777777777",
      ref: "fake-ci:ci-b-s2-unk",
    };
    const unknownRcpt: Fact = {
      v,
      ...channel,
      kind: "receipt",
      nativeId: "rcpt-s1-plain-unknown",
      revision: "1",
      actorKey: "fake-dws",
      chatKey: "C1",
      origin: "program",
      occurredAt: failedDraftFact.occurredAt + 4_000,
      receivedAt: failedDraftFact.receivedAt + 4_000,
      ref: "fake-dws:rcpt-s1-plain-unknown",
      rev: 1,
      actionRef: "action:send:s1-plain-unknown",
      target: { ...originalTarget },
      state: "unknown",
    };
    const ob1: Obligation = makeObligation(seg1, {
      id: "ob-1",
      deliverableKey: "deploy:DEV:A",
      evidence: [evidenceOf(deliveryFact), evidenceOf(unknownRcpt)],
    });
    const ob2: Obligation = makeObligation(seg2, {
      id: "ob-2",
      deliverableKey: "deploy:TEST:B",
      evidence: [evidenceOf(ciB)],
    });

    // 3a. 整条消息无分句 unknown 同时被 s1 普通 evidence 引用 -> 对 s2 必须 reconcile
    const dWithWhole = makeDecision(b.snapshot, seg2, {
      obligations: [ob1, ob2],
      evidence: [seg2, evidenceOf(ciB)],
      changes: [{
        request: b.conversation.request,
        purpose: "whole_msg_unknown",
        proposal: "notify",
        evidence: [evidenceOf(unknownRcpt)],
      }],
    });
    const c: Conversation = {
      ...b.conversation,
      request: seg2,
      facts: [...b.conversation.facts, ciB, unknownRcpt],
    };
    expect(planReply(b.snapshot, dWithWhole, c)).toMatchObject({ status: "reconcile" });

    // 3b. 即便没有整条 change，仅被 s1 普通 evidence 引用（未绑定 s1 明确 notify）-> 对 s2 仍须 reconcile
    const dPlainOnly = makeDecision(b.snapshot, seg2, {
      obligations: [ob1, ob2],
      evidence: [seg2, evidenceOf(ciB)],
    });
    expect(planReply(b.snapshot, dPlainOnly, c)).toMatchObject({ status: "reconcile" });
  });

  test("4. 仅余单责任时也不能证明切换分句后的草稿归属，无可靠绑定一律 clarify（不猜正文也不按数量确权）", () => {
    const b = buildBaseline();
    const segB = { ...b.conversation.request, segmentId: "s2" };
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-only-one",
      attemptRef: "fixture:attempt:b-only-one",
      environment: "DEV",
      commit: "8888888888888888888888888888888888888888",
      servedVersion: "8888888888888888888888888888888888888888",
      ref: "fake-ci:ci-b-only-one",
    };
    const obB: Obligation = makeObligation(segB, {
      id: "ob-b",
      deliverableKey: "deploy:DEV:B",
      evidence: [evidenceOf(ciB)],
    });
    const dOnlyB = makeDecision(b.snapshot, segB, {
      obligations: [obB],
      evidence: [segB, evidenceOf(ciB)],
    });

    // 4a. 仅余单责任 ob-b（s2），沿用 A 旧稿正文 -> 不得放行 A 正文，返回 clarify
    const cWithAText: Conversation = {
      ...b.conversation,
      request: segB,
      facts: [...b.conversation.facts, ciB],
    };
    const planA = planReply(b.snapshot, dOnlyB, cWithAText);
    expect(planA).toMatchObject({ status: "clarify" });
    expect(JSON.stringify(planA)).not.toContain("A 分支已部署到 DEV");

    // 4b. 即使正文写成 B 文案，因 B0 draft 缺少 segmentId/obligationId 绑定，仍不得猜文本或按单责任数量确权 -> clarify
    const cWithBText: Conversation = {
      ...cWithAText,
      draft: { ...cWithAText.draft!, text: "B 分支已部署到 DEV，麻烦看下。" },
    };
    expect(planReply(b.snapshot, dOnlyB, cWithBText)).toMatchObject({ status: "clarify" });
  });

  test("5. 孟浩无责任行且成功仅在 judgment 时，13:51 通知带正确提交号或不带均须拦旧稿，且不凭提交号直接 skip", () => {
    const after = mengHaoAt(sample, thanksFact.receivedAt);
    const makeNoObDecision = (nextKind: "reply" | "close" = "reply") => makeDecision(after.snapshot, after.conversation.request, {
      obligations: [],
      nextKind,
      evidence: [after.conversation.request, evidenceOf(deliveryFact)],
      changes: [{
        request: after.conversation.request,
        purpose: "ack_only",
        proposal: "respond",
        evidence: [evidenceOf(ackFact)],
      }],
    });
    const draft = {
      text: `A 分支已部署到 DEV（版本 ${sample.m.slice(0, 7)}），麻烦看下。`,
      target: { ...originalTarget },
      basis: basisOf(after.snapshot),
    };

    // 5a. 13:51 主人通知 e3 带正确提交号 sample.m -> 未核实归属交付不得视作他项过滤 e3，必须拦旧稿返回 stale
    const convWithCommit: Conversation = { ...after.conversation, draft };
    expect(planReply(after.snapshot, makeNoObDecision("reply"), convWithCommit)).toMatchObject({ status: "stale" });

    // 5b. 13:51 主人通知不带提交号 -> 同样须拦旧稿返回 stale
    const convNoCommit: Conversation = {
      ...after.conversation,
      facts: after.conversation.facts.map(f =>
        f.nativeId === ownerNotifyFact.nativeId && f.kind === "chat"
          ? { ...f, text: "A 已部署到 DEV，麻烦看下" }
          : f),
      draft,
    };
    expect(planReply(after.snapshot, makeNoObDecision("reply"), convNoCommit)).toMatchObject({ status: "stale" });

    // 5c. 不可仅凭正文含提交号（且交付未绑定）直接认定已通知 skip -> 保持未决 clarify
    const dTrySkip = makeDecision(after.snapshot, after.conversation.request, {
      obligations: [],
      nextKind: "close",
      evidence: [after.conversation.request, evidenceOf(deliveryFact), evidenceOf(ownerNotifyFact)],
      changes: [{
        request: after.conversation.request,
        purpose: "notify_dev",
        proposal: "notify",
        evidence: [evidenceOf(ownerNotifyFact)],
      }],
    });
    expect(planReply(after.snapshot, dTrySkip, after.conversation)).toMatchObject({ status: "clarify" });

    // 5d. 11:58:36 尚无 13:51 通知且 11:37 收到已归类 respond 时，普通无责任请求仍可正常拟稿 draft
    const before = mengHaoAt(sample, failedDraftFact.receivedAt);
    const dBefore = makeDecision(before.snapshot, before.conversation.request, {
      obligations: [],
      evidence: [before.conversation.request, evidenceOf(deliveryFact)],
      changes: [{
        request: before.conversation.request,
        purpose: "ack_only",
        proposal: "respond",
        evidence: [evidenceOf(ackFact)],
      }],
    });
    const convBefore: Conversation = {
      ...before.conversation,
      draft: { text: draft.text, target: { ...originalTarget }, basis: basisOf(before.snapshot) },
    };
    expect(planReply(before.snapshot, dBefore, convBefore).status).toBe("draft");
  });

  test("6. 无责任行 deliver 绑定 A、judgment 另有未绑定 B 时，误引只带 B 提交号的通知不能核销 A；可信 A 通知仍防重", () => {
    const b = buildBaseline();
    const mB = "9999999999999999999999999999999999999999";
    const ciB: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci-b-unbound-commit",
      attemptRef: "fixture:attempt:b-unbound",
      environment: "TEST",
      commit: mB,
      servedVersion: mB,
      occurredAt: deliveryFact.occurredAt + 10_000,
      receivedAt: deliveryFact.receivedAt + 10_000,
      ref: "fake-ci:ci-b-unbound",
    };
    const noticeOnlyBCommit = makeChat({
      nativeId: "e-only-b-commit",
      chatKey: "C2",
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      text: `已部署完成，版本是 ${mB}`,
    });

    // 6a. 误引只带未绑定 B 提交号的通知去核销 A -> 冲突保留未决 clarify，不得 skip 漏回
    const dWrongBCommit = makeDecision(b.snapshot, b.conversation.request, {
      obligations: [],
      nextKind: "close",
      evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciB), evidenceOf(noticeOnlyBCommit)],
      changes: [
        {
          request: b.conversation.request,
          purpose: "deliver_a_dev",
          proposal: "deliver",
          evidence: [evidenceOf(deliveryFact)],
        },
        {
          request: b.conversation.request,
          purpose: "notify_a_dev",
          proposal: "notify",
          evidence: [evidenceOf(noticeOnlyBCommit)],
        },
      ],
    });
    const cWithB: Conversation = { ...b.conversation, facts: [...b.conversation.facts, ciB, noticeOnlyBCommit] };
    expect(planReply(b.snapshot, dWrongBCommit, cWithB)).toMatchObject({ status: "clarify" });

    // 6b. 可信 A 通知（带 A 提交号或不带他项提交号）仍防重返回 skip
    for (const [id, text] of [
      ["e-a-commit", `A 已部署到 DEV，版本是 ${sample.m}`],
      ["e-a-plain", "A 已部署到 DEV，请查看"],
    ] as const) {
      const noticeA = makeChat({
        nativeId: id,
        chatKey: "C2",
        occurredAt: deliveryFact.occurredAt + 60_000,
        receivedAt: deliveryFact.receivedAt + 60_000,
        text,
      });
      const dValidA = makeDecision(b.snapshot, b.conversation.request, {
        obligations: [],
        nextKind: "close",
        evidence: [b.conversation.request, evidenceOf(deliveryFact), evidenceOf(ciB), evidenceOf(noticeA)],
        changes: [
          {
            request: b.conversation.request,
            purpose: "deliver_a_dev",
            proposal: "deliver",
            evidence: [evidenceOf(deliveryFact)],
          },
          {
            request: b.conversation.request,
            purpose: "notify_a_dev",
            proposal: "notify",
            evidence: [evidenceOf(noticeA)],
          },
        ],
      });
      const cValidA: Conversation = { ...b.conversation, facts: [...b.conversation.facts, ciB, noticeA] };
      expect(planReply(b.snapshot, dValidA, cValidA).status, id).toBe("skip");
    }
  });

  test("7. 当前未绑定交付与旧版共享提交号时，不能据旧版排除当前通知（带或不带提交号均须拦旧稿，且不凭提交号确权）", () => {
    const after = mengHaoAt(sample, thanksFact.receivedAt);
    const snapshotRev2 = { ...after.snapshot, rev: 2 };
    const ciRev2SharedCommit: DeliveryFact = {
      ...deliveryFact,
      nativeId: "ci2-shared-commit",
      rev: 2,
      attemptRef: "fixture:attempt:rev2-shared",
      commit: sample.m,
      servedVersion: sample.m,
      occurredAt: deliveryFact.occurredAt + 60_000,
      receivedAt: deliveryFact.receivedAt + 60_000,
      ref: "fake-ci:ci2-shared",
    };
    const dReply = makeDecision(snapshotRev2, after.conversation.request, {
      obligations: [],
      nextKind: "reply",
      evidence: [after.conversation.request, evidenceOf(ciRev2SharedCommit)],
      changes: [{
        request: after.conversation.request,
        purpose: "ack_only",
        proposal: "respond",
        evidence: [evidenceOf(ackFact)],
      }],
    });
    const draft = {
      text: `A 分支已部署到 DEV（版本 ${sample.m.slice(0, 7)}），麻烦看下。`,
      target: { ...originalTarget },
      basis: basisOf(snapshotRev2),
    };

    // 7a. 13:51 e3 带与旧版共享的提交号 sample.m -> 不能据 rev=1 旧版过滤 e3，必须拦旧稿返回 stale
    const cSharedWithCommit: Conversation = {
      ...after.conversation,
      facts: [...after.conversation.facts, ciRev2SharedCommit],
      draft,
    };
    expect(planReply(snapshotRev2, dReply, cSharedWithCommit)).toMatchObject({ status: "stale" });

    // 7b. 13:51 通知不带提交号 -> 同样拦旧稿返回 stale
    const cSharedNoCommit: Conversation = {
      ...cSharedWithCommit,
      facts: cSharedWithCommit.facts.map(f =>
        f.nativeId === ownerNotifyFact.nativeId && f.kind === "chat"
          ? { ...f, text: "A 已部署到 DEV，麻烦看下" }
          : f),
    };
    expect(planReply(snapshotRev2, dReply, cSharedNoCommit)).toMatchObject({ status: "stale" });

    // 7c. 仍不凭提交号直接确权 skip（当前交付未绑定 -> clarify）
    const dTrySkip = makeDecision(snapshotRev2, after.conversation.request, {
      obligations: [],
      nextKind: "close",
      evidence: [after.conversation.request, evidenceOf(ciRev2SharedCommit), evidenceOf(ownerNotifyFact)],
      changes: [{
        request: after.conversation.request,
        purpose: "notify_dev",
        proposal: "notify",
        evidence: [evidenceOf(ownerNotifyFact)],
      }],
    });
    expect(planReply(snapshotRev2, dTrySkip, { ...cSharedWithCommit, draft: undefined })).toMatchObject({ status: "clarify" });
  });
});
