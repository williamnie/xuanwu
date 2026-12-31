import {
  MATTER_VERSION,
  type Basis,
  type Conversation,
  type Decision,
  type DeliveryFact,
  type Evidence,
  type MatterSnapshot,
  type Obligation,
  type PlanReply,
  type ReplyPlan,
} from "../../matters/contracts.ts";
import {
  buildObligationScope,
  checkUnresolvedIntents,
  cloneBasis,
  factExactKey,
  factSlotKey,
  findValidOwnerNotifications,
  hasAmbiguousSentReceipt,
  hasValidWithdrawIntent,
  indexFacts,
  indexWatermarks,
  isSameObligationSentReceipt,
  isValidOwnerNotification,
  isValidWaiverFact,
  latestReceiptsForTarget,
  nonEmpty,
  resolveCitedFacts,
  sameAddress,
  sameEvidence,
  sameEvidenceBase,
  sameWatermarkMaps,
  validAddress,
  watermarkKey,
} from "./evidence.ts";

function validBasisNumbers(basis: Basis): boolean {
  return Number.isSafeInteger(basis.rev) && basis.rev >= 1
    && Number.isSafeInteger(basis.lastSeq) && basis.lastSeq >= 0
    && Number.isSafeInteger(basis.decidedSeq) && basis.decidedSeq >= 0 && basis.decidedSeq <= basis.lastSeq;
}

function selectObligations(
  obligations: readonly Obligation[],
  request: Evidence,
): { ok: true; matched: readonly Obligation[] } | { ok: false; reason: string } {
  const exact = obligations.filter(ob => sameEvidence(ob.request, request));
  if (exact.length > 0) return { ok: true, matched: exact };
  if (request.segmentId === undefined) {
    const segmented = obligations.filter(ob => sameEvidenceBase(ob.request, request) && ob.request.segmentId !== undefined);
    if (segmented.length > 0) {
      return { ok: false, reason: "原消息包含分段请求，缺少明确分段标识，需先澄清回复对象" };
    }
  }
  return { ok: true, matched: [] };
}

function collectCitedEvidence(
  decision: Decision,
  matchedObligations: readonly Obligation[],
  reqChanges: Decision["judgment"]["changes"],
): Evidence[] {
  const list: Evidence[] = [...decision.judgment.evidence];
  for (const change of reqChanges) list.push(...change.evidence);
  for (const ob of matchedObligations) list.push(...ob.evidence);
  return list;
}

function findDeliveryDowngrade(
  factIndex: ReturnType<typeof indexFacts> & object,
  obDeliveries: readonly DeliveryFact[],
  claimsDelivered: boolean,
  currentRev: number,
): "reconcile" | "stale" | null {
  for (const d of obDeliveries) {
    const latest = factIndex.latestBySlot.get(factSlotKey(d));
    if (!latest || latest.kind !== "delivery" || latest.unavailable) continue;
    if (latest.state === "unknown") return "reconcile";
    if (claimsDelivered && (latest.state === "failed" || latest.state === "pending")) return "stale";
    if (claimsDelivered && latest.rev === currentRev && latest.state === "succeeded") {
      const envUpper = latest.environment.trim().toUpperCase();
      for (const other of factIndex.latestBySlot.values()) {
        if (other.kind !== "delivery" || other.unavailable || other === latest) continue;
        if (other.rev !== currentRev || other.environment.trim().toUpperCase() !== envUpper) continue;
        if (other.occurredAt > latest.occurredAt || other.receivedAt > latest.receivedAt) {
          if (other.state === "unknown") return "reconcile";
          if (other.state === "failed" || other.state === "pending") return "stale";
        }
      }
    }
  }
  return null;
}

export const planReply: PlanReply = (snapshot: MatterSnapshot, decision: Decision, conversation: Conversation): ReplyPlan => {
  // 1. 协议版本、必填标识与结构完整性校验
  if (snapshot.v !== MATTER_VERSION || decision.basis.v !== MATTER_VERSION
    || (conversation.draft && conversation.draft.basis.v !== MATTER_VERSION)) {
    return { status: "clarify", reason: "事项或决定的协议版本无效，无法规划回复" };
  }
  if (!nonEmpty(snapshot.matterId) || !nonEmpty(decision.basis.matterId)) {
    return { status: "clarify", reason: "缺少有效的事项编号，无法规划回复" };
  }
  if (decision.basis.matterId !== snapshot.matterId) {
    return { status: "clarify", reason: "决定所属事项与当前事项不一致，请先核实归属" };
  }
  if (conversation.draft && conversation.draft.basis.matterId !== snapshot.matterId) {
    return { status: "clarify", reason: "草稿所属事项与当前事项不一致，禁止沿用" };
  }
  if (!validBasisNumbers(snapshot) || !validBasisNumbers(decision.basis)
    || (conversation.draft && !validBasisNumbers(conversation.draft.basis))) {
    return { status: "clarify", reason: "事项版本或事件序号不合法，无法规划回复" };
  }
  const { request, original, current } = conversation;
  if (!nonEmpty(request.source) || !nonEmpty(request.accountKey) || !nonEmpty(request.nativeId)
    || !nonEmpty(request.revision) || !validAddress(original)) {
    return { status: "clarify", reason: "原请求标识或收件地址不完整，不能猜收件人" };
  }

  const factIndex = indexFacts(conversation.facts);
  if (typeof factIndex === "string") return { status: "clarify", reason: factIndex };

  const snapshotWms = indexWatermarks(snapshot.watermarks);
  const decisionWms = indexWatermarks(decision.basis.watermarks);
  const convWms = indexWatermarks(conversation.watermarks);
  const draftWms = conversation.draft ? indexWatermarks(conversation.draft.basis.watermarks) : null;
  if (!snapshotWms || !decisionWms || !convWms || (conversation.draft && !draftWms)) {
    return { status: "clarify", reason: "会话水位格式无效或存在冲突，需先核实" };
  }

  // 2. 严格匹配 segmentId 选定责任与变更，优先检查未知外部回执与未知交付
  const obResult = selectObligations(decision.obligations, request);
  if (!obResult.ok) return { status: "clarify", reason: obResult.reason };
  const matchedObligations = obResult.matched;
  const reqChanges = decision.judgment.changes.filter(ch => sameEvidence(ch.request, request));
  const citedEvidence = collectCitedEvidence(decision, matchedObligations, reqChanges);

  const reqSlot = factSlotKey(request);
  const reqExactFact = factIndex.byExact.get(factExactKey(request));
  const reqLatestFact = factIndex.latestBySlot.get(reqSlot);
  const reqFactForIdentity = reqExactFact ?? reqLatestFact;
  const requestAt = reqFactForIdentity ? reqFactForIdentity.occurredAt : null;
  const scope = buildObligationScope(factIndex, decision, matchedObligations, reqChanges, original, snapshot.rev, requestAt);

  const receipts = latestReceiptsForTarget(factIndex, original, snapshot.rev);
  const relevantReceipts = receipts.filter(r => {
    const slot = factSlotKey(r);
    return scope.matchedSlots.has(slot) || !scope.otherBoundSlots.has(slot);
  });
  if (relevantReceipts.some(r => r.state === "unknown" || (r.rev === snapshot.rev && !!r.unavailable))) {
    return { status: "reconcile", reason: "存在结果未知或缺失的发送回执，请先对账核实，禁止盲目重发" };
  }

  if (decision.judgment.next.kind === "reply" || conversation.draft) {
    const citedFacts = resolveCitedFacts(citedEvidence, factIndex);
    const unknownDelivery = citedFacts.some(f => {
      const latest = factIndex.latestBySlot.get(factSlotKey(f));
      return latest?.kind === "delivery" && !latest.unavailable && latest.state === "unknown";
    });
    if (unknownDelivery) {
      return { status: "reconcile", reason: "所依据的交付结果仍处于未知状态，请先核实再决定回复" };
    }
  }

  // 3. 原账号、会话、分段、收件目标及引用证据完整性/撤权校验 (R15 & ①⑤)
  if (request.source !== original.source || request.accountKey !== original.accountKey) {
    return { status: "clarify", reason: "原请求来源或账号与目标收件地址不一致，禁止误发" };
  }
  if (!validAddress(current)) {
    return { status: "clarify", reason: "当前收件账号或会话无法核实，不能猜收件人" };
  }
  if (!sameAddress(current, original)) {
    return { status: "clarify", reason: "当前收件账号、会话或收件人与原请求不一致，不能自动改收件人" };
  }
  if (conversation.draft && (!validAddress(conversation.draft.target) || !sameAddress(conversation.draft.target, original))) {
    return { status: "clarify", reason: "草稿收件目标与原请求账号或会话不一致，禁止误发" };
  }
  for (const ob of matchedObligations) {
    if (!validAddress(ob.beneficiary) || !sameAddress(ob.beneficiary, original)) {
      return { status: "clarify", reason: "责任记录中的收件对象与原请求账号或会话不一致，禁止误发" };
    }
  }
  if (decision.obligations.length > 0 && matchedObligations.length === 0) {
    return { status: "clarify", reason: "当前决定中的责任记录与该请求或分段不匹配，禁止跨段套用" };
  }
  if (decision.obligations.length === 0) {
    const hasOtherSegmentChange = decision.judgment.changes.some(ch =>
      sameEvidenceBase(ch.request, request) && !sameEvidence(ch.request, request));
    const hasOtherSegmentEvidence = decision.judgment.evidence.some(ev =>
      sameEvidenceBase(ev, request) && !sameEvidence(ev, request));
    const mentionsExactRequest = reqChanges.length > 0
      || decision.judgment.evidence.some(ev => sameEvidence(ev, request));
    if ((hasOtherSegmentChange || hasOtherSegmentEvidence) && !mentionsExactRequest) {
      return { status: "clarify", reason: "当前决定仅针对该消息的其他分段，禁止套用到当前分段" };
    }
  }

  const reqInSnapshot = snapshot.events.some(ev => sameEvidenceBase(ev.evidence, request));
  if (!reqLatestFact && !reqInSnapshot) {
    return { status: "clarify", reason: "找不到对应的原请求依据，不能拟定回复" };
  }
  if (reqLatestFact?.unavailable || reqExactFact?.unavailable) {
    const kind = reqLatestFact?.unavailable ?? reqExactFact?.unavailable;
    const label = kind === "revoked" ? "权限已撤销" : kind === "deleted" ? "已删除" : "已缺失";
    return { status: "clarify", reason: `原请求来源${label}，无法核实并继续回复` };
  }
  if (reqFactForIdentity && reqFactForIdentity.kind === "chat") {
    if (reqFactForIdentity.chatKey !== original.chatKey) {
      return { status: "clarify", reason: "原请求消息所在会话与目标地址不一致，禁止误发" };
    }
    if (reqFactForIdentity.direction === "incoming" && (reqFactForIdentity.actorKey !== original.recipientKey || reqFactForIdentity.origin === "owner")) {
      return { status: "clarify", reason: "原请求发言人与目标收件人不匹配，禁止误发" };
    }
    if (reqFactForIdentity.direction === "outgoing" && reqFactForIdentity.recipientKey !== original.recipientKey) {
      return { status: "clarify", reason: "原承诺消息的接收对象与目标收件人不匹配，禁止误发" };
    }
    if (request.segmentId !== undefined && reqFactForIdentity.segments
      && !reqFactForIdentity.segments.some(s => s.id === request.segmentId)) {
      return { status: "clarify", reason: "原请求消息中找不到指定的分段标识，无法核实回复目标" };
    }
  }

  for (const latest of factIndex.latestBySlot.values()) {
    if (latest.kind === "approval" && latest.unavailable === "revoked") {
      return { status: "clarify", reason: "相关授权已被撤销，禁止继续拟定回复" };
    }
    if (latest.kind === "chat" && latest.unavailable === "revoked"
      && latest.source === original.source && latest.accountKey === original.accountKey && latest.chatKey === original.chatKey) {
      return { status: "clarify", reason: "原会话来源权限已撤销，无法核实并继续回复" };
    }
  }

  let hasRevisedCitedEvidence = false;
  for (const ev of citedEvidence) {
    const latest = factIndex.latestBySlot.get(factSlotKey(ev));
    if (!latest) {
      return { status: "clarify", reason: "决定或责任引用的关键证据在当前会话事实中缺失，无法核实" };
    }
    if (latest.unavailable) {
      const label = latest.unavailable === "revoked" ? "已撤权" : latest.unavailable === "deleted" ? "已删除" : "已缺失";
      return { status: "clarify", reason: `决定所依据的事实${label}，不能沿用旧依据拟稿` };
    }
    if (latest.revision !== ev.revision) hasRevisedCitedEvidence = true;
  }

  // 4. 缺口与原会话水位存在性校验
  if (nonEmpty(conversation.gap)) {
    return { status: "clarify", reason: `原会话存在消息缺口（${conversation.gap}），无法确认是否有变动或已通知` };
  }
  if (!convWms.has(watermarkKey(original))) {
    return { status: "clarify", reason: "缺少原会话的水位信息，无法核实会话是否变化" };
  }

  // 5. 版本、序号、水位、修订及部署降级校验 (stale / reconcile)
  const validOwnerNotices = findValidOwnerNotifications(factIndex, original, scope);
  const crossChatNotice = validOwnerNotices.find(n => n.chatKey !== original.chatKey) ?? validOwnerNotices[0];

  if (decision.basis.rev !== snapshot.rev) {
    return { status: "stale", reason: "需求范围版本已变化，旧决定已过期，需重新判断" };
  }
  if (decision.basis.lastSeq !== snapshot.lastSeq || decision.basis.decidedSeq < snapshot.lastSeq || decision.pendingSeqs.length > 0) {
    return {
      status: "stale",
      reason: crossChatNotice
        ? "主人已明确通知原请求人同一结果且事项有新事件，旧草稿已失效"
        : "事项已有未处理的新事件，旧决定已过期，需重新判断",
    };
  }
  if (!sameWatermarkMaps(decisionWms, convWms) || !sameWatermarkMaps(snapshotWms, convWms)) {
    return {
      status: "stale",
      reason: crossChatNotice
        ? "主人已明确通知原请求人同一结果，会话水位已变化，旧草稿已失效"
        : "相关会话水位已变化，原会话可能有新消息，旧决定已过期",
    };
  }
  if (conversation.draft && draftWms) {
    const db = conversation.draft.basis;
    if (db.rev !== snapshot.rev || db.lastSeq !== snapshot.lastSeq || db.decidedSeq < snapshot.lastSeq
      || !sameWatermarkMaps(draftWms, convWms)) {
      return {
        status: "stale",
        reason: crossChatNotice
          ? "主人已明确通知原请求人同一结果，旧草稿依据已过期"
          : "草稿所依据的版本或会话水位已过期，旧稿不能继续发送",
      };
    }
  }
  if (reqLatestFact && reqLatestFact.revision !== request.revision) {
    return { status: "stale", reason: "原请求消息已有新修订，旧草稿已失效，请重新判断" };
  }
  if (hasRevisedCitedEvidence) {
    return { status: "stale", reason: "决定所依据的证据已有新修订，旧草稿已失效，请重新判断" };
  }

  const claimsDelivered = matchedObligations.some(ob => ob.progress === "delivered")
    || reqChanges.some(ch => ch.proposal === "deliver");
  if (decision.judgment.next.kind === "reply" || conversation.draft) {
    const downgrade = findDeliveryDowngrade(factIndex, scope.obDeliveries, claimsDelivered, snapshot.rev);
    if (downgrade === "reconcile") {
      return { status: "reconcile", reason: "同一版本环境的最新部署结果未知，请先对账核实" };
    }
    if (downgrade === "stale") {
      return { status: "stale", reason: "对应部署状态已变为失败或待定，旧成功草稿不能继续发送" };
    }
  }

  // 6. 主脑判断、事项状态、同责任已发回执与 R03/R04 核验
  if (decision.judgment.choice === "clarify") {
    return { status: "clarify", reason: nonEmpty(decision.judgment.reason) ? decision.judgment.reason : "存在歧义，需先向主人澄清" };
  }

  const intentBlock = checkUnresolvedIntents(snapshot.intents, snapshot.rev);
  if (snapshot.state === "paused" || intentBlock === "pause") {
    if (conversation.draft || decision.judgment.next.kind === "reply") {
      return { status: "stale", reason: "事项已暂停，旧草稿不能继续发送" };
    }
    return { status: "skip", reason: "事项已暂停，当前无需发送回复" };
  }
  if (intentBlock === "suggest" && (conversation.draft || decision.judgment.next.kind === "reply")) {
    return { status: "stale", reason: "存在未决的需求变更建议，旧草稿已失效，请重新判断" };
  }

  if (receipts.some(r => isSameObligationSentReceipt(r, original, scope))) {
    return { status: "skip", reason: "当前责任的结果通知已确认发送过回执，无需重复回复" };
  }
  if (hasAmbiguousSentReceipt(receipts, original, scope)) {
    return { status: "reconcile", reason: "同一会话存在多个责任且有未绑定具体责任的已发回执，请先核实归属" };
  }

  const allObligationsResolved = (kind: "notified" | "waived") =>
    matchedObligations.length > 0 && matchedObligations.every(ob =>
      ob.progress === kind || reqChanges.some(ch => ch.obligationId === ob.id && ch.proposal === (kind === "notified" ? "notify" : "waive")));
  const claimsNotified = allObligationsResolved("notified")
    || (matchedObligations.length === 0 && reqChanges.some(ch => ch.proposal === "notify"));
  const claimsWaived = allObligationsResolved("waived")
    || (matchedObligations.length === 0 && reqChanges.some(ch => ch.proposal === "waive"));
  const closingOrIgnored = snapshot.state === "cancelled" || snapshot.state === "closed"
    || decision.judgment.next.kind === "close" || decision.judgment.choice === "ignore";

  if (claimsNotified) {
    const obEvidence = matchedObligations.flatMap(ob => ob.evidence);
    const changeEvidence = reqChanges.flatMap(ch => ch.evidence);
    const notifyPool = obEvidence.length > 0 || changeEvidence.length > 0
      ? resolveCitedFacts([...obEvidence, ...changeEvidence], factIndex)
      : validOwnerNotices;
    const verified = notifyPool.some(f =>
      isValidOwnerNotification(f, original, factIndex, scope, true)
      || (f.kind === "receipt" && isSameObligationSentReceipt(f, original, scope)));
    if (!verified) {
      return { status: "clarify", reason: "缺少与当前责任和结果绑定的有效通知证据，不能抵销承诺" };
    }
    return { status: "skip", reason: "已核实主人明确通知原请求人同一结果，无需重复回复" };
  }

  if (claimsWaived || closingOrIgnored) {
    const obEvidence = matchedObligations.flatMap(ob => ob.evidence);
    const changeEvidence = reqChanges.flatMap(ch => ch.evidence);
    const explicitEvidence = [...obEvidence, ...changeEvidence];
    const waiverFacts = resolveCitedFacts(explicitEvidence.length > 0 ? explicitEvidence : decision.judgment.evidence, factIndex);
    const hasVerifiedWaiver = waiverFacts.some(f => isValidWaiverFact(f, original, factIndex, scope))
      || hasValidWithdrawIntent(snapshot.intents, original, factIndex, snapshot.rev);
    if (!hasVerifiedWaiver) {
      return { status: "clarify", reason: "改措辞、催回复、拒稿或缺少明确免回依据均不能直接略过，请向主人核实" };
    }
    return { status: "skip", reason: "已有可信依据确认无需回复，略过本次拟稿" };
  }

  if (decision.judgment.next.kind === "ask") {
    return { status: "clarify", reason: nonEmpty(decision.judgment.next.reason) ? decision.judgment.next.reason : "当前需先向主人确认后再决定回复" };
  }

  if (decision.judgment.next.kind !== "reply") {
    if (conversation.draft) {
      return { status: "stale", reason: "当前决定下一步已不再是回复，旧草稿不能继续发送" };
    }
    return { status: "skip", reason: "当前阶段尚未到回复时机，暂不拟稿" };
  }

  // 7. 准备输出拟稿计划：再次拦截主人已跨会话通知同一结果的旧稿
  if (validOwnerNotices.length > 0) {
    return {
      status: "stale",
      reason: crossChatNotice && crossChatNotice.chatKey !== original.chatKey
        ? "主人已在其他会话明确通知原请求人同一结果，旧草稿已失效，请交主脑重新判断"
        : "主人已明确通知原请求人同一结果，旧草稿已失效，请交主脑重新判断",
    };
  }

  if (!conversation.draft || !nonEmpty(conversation.draft.text)) {
    return { status: "clarify", reason: "缺少主脑拟好的回复正文，不能伪造回复内容" };
  }

  return {
    status: "draft",
    target: { ...original },
    text: conversation.draft.text,
    basis: cloneBasis(decision.basis),
    request: { ...request },
  };
};
