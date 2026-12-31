import {
  MATTER_VERSION,
  type Basis,
  type Conversation,
  type Decision,
  type Evidence,
  type MatterSnapshot,
  type Obligation,
  type PlanReply,
  type ReplyPlan,
} from "../../matters/contracts.ts";
import {
  checkUnresolvedIntents,
  cloneBasis,
  factExactKey,
  factSlotKey,
  findValidOwnerNotifications,
  hasValidWithdrawIntent,
  indexFacts,
  indexWatermarks,
  isValidOwnerNotification,
  isValidWaiverFact,
  latestReceiptsForTarget,
  nonEmpty,
  resolveCitedFacts,
  sameAddress,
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
  const sameBase = obligations.filter(ob => sameEvidenceBase(ob.request, request));
  if (request.segmentId !== undefined) {
    return { ok: true, matched: sameBase.filter(ob => ob.request.segmentId === request.segmentId) };
  }
  const segmentIds = new Set(sameBase.map(ob => ob.request.segmentId).filter((s): s is string => s !== undefined));
  if (segmentIds.size > 1) {
    return { ok: false, reason: "原消息包含多个分段请求，缺少明确分段标识，需先澄清回复对象" };
  }
  return { ok: true, matched: sameBase };
}

function collectCitedEvidence(
  decision: Decision,
  matchedObligations: readonly Obligation[],
  request: Evidence,
): Evidence[] {
  const list: Evidence[] = [...decision.judgment.evidence];
  for (const change of decision.judgment.changes) {
    if (sameEvidenceBase(change.request, request)) list.push(...change.evidence);
  }
  for (const ob of matchedObligations) list.push(...ob.evidence);
  return list;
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

  // 2. 外部发送或关联交付结果未知时，必须优先对账，禁止盲目重发
  const receipts = latestReceiptsForTarget(factIndex, original, snapshot.rev);
  if (receipts.some(r => r.state === "unknown" || (r.rev === snapshot.rev && !!r.unavailable))) {
    return { status: "reconcile", reason: "存在结果未知或缺失的发送回执，请先对账核实，禁止盲目重发" };
  }

  const obResult = selectObligations(decision.obligations, request);
  if (!obResult.ok) return { status: "clarify", reason: obResult.reason };
  const matchedObligations = obResult.matched;
  const citedEvidence = collectCitedEvidence(decision, matchedObligations, request);
  const citedFacts = resolveCitedFacts(citedEvidence, factIndex);

  if (decision.judgment.next.kind === "reply" || conversation.draft) {
    const unknownDelivery = citedFacts.some(f => {
      const latest = factIndex.latestBySlot.get(factSlotKey(f));
      return latest?.kind === "delivery" && !latest.unavailable && latest.state === "unknown";
    });
    if (unknownDelivery) {
      return { status: "reconcile", reason: "所依据的交付结果仍处于未知状态，请先核实再决定回复" };
    }
  }

  // 3. 原账号、会话、收件目标及撤权/失效证据校验 (R15)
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
    const mentionsRequest = decision.judgment.evidence.some(ev => sameEvidenceBase(ev, request))
      || decision.judgment.changes.some(ch => sameEvidenceBase(ch.request, request));
    if (!mentionsRequest) {
      return { status: "clarify", reason: "当前决定未覆盖该原请求的责任记录，无法确认回复目标" };
    }
  }

  const reqSlot = factSlotKey(request);
  const reqExactFact = factIndex.byExact.get(factExactKey(request));
  const reqLatestFact = factIndex.latestBySlot.get(reqSlot);
  const reqInSnapshot = snapshot.events.some(ev => sameEvidenceBase(ev.evidence, request));

  if (!reqLatestFact && !reqInSnapshot) {
    return { status: "clarify", reason: "找不到对应的原请求依据，不能拟定回复" };
  }
  if (reqLatestFact?.unavailable || reqExactFact?.unavailable) {
    const kind = reqLatestFact?.unavailable ?? reqExactFact?.unavailable;
    const label = kind === "revoked" ? "权限已撤销" : kind === "deleted" ? "已删除" : "已缺失";
    return { status: "clarify", reason: `原请求来源${label}，无法核实并继续回复` };
  }
  const reqFactForIdentity = reqExactFact ?? reqLatestFact;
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
  for (const ev of citedEvidence) {
    const latest = factIndex.latestBySlot.get(factSlotKey(ev));
    if (latest?.unavailable) {
      const label = latest.unavailable === "revoked" ? "已撤权" : latest.unavailable === "deleted" ? "已删除" : "已缺失";
      return { status: "clarify", reason: `决定所依据的事实${label}，不能沿用旧依据拟稿` };
    }
  }

  // 4. 缺口与原会话水位存在性校验
  if (nonEmpty(conversation.gap)) {
    return { status: "clarify", reason: `原会话存在消息缺口（${conversation.gap}），无法确认是否有变动或已通知` };
  }
  if (!convWms.has(watermarkKey(original))) {
    return { status: "clarify", reason: "缺少原会话的水位信息，无法核实会话是否变化" };
  }

  // 5. 版本、序号、水位与修订新鲜度校验 (stale)
  const requestAt = reqFactForIdentity ? reqFactForIdentity.occurredAt : null;
  const validOwnerNotices = findValidOwnerNotifications(factIndex, original, snapshot.rev, requestAt);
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

  // 6. 主脑判断、事项状态、已发送回执与 R03/R04 核验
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

  const sentForCurrent = receipts.some(r =>
    !r.unavailable && r.rev === snapshot.rev && sameAddress(r.target, original) && r.state === "sent");
  if (sentForCurrent) {
    return { status: "skip", reason: "当前版本已确认发送过回执，无需重复回复" };
  }

  const reqChanges = decision.judgment.changes.filter(ch => sameEvidenceBase(ch.request, request));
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
      isValidOwnerNotification(f, original, factIndex, snapshot.rev, requestAt)
      || (f.kind === "receipt" && !f.unavailable && f.rev === snapshot.rev && sameAddress(f.target, original) && f.state === "sent"));
    if (!verified) {
      return { status: "clarify", reason: "缺少有效的已通知证据（仅回复收到、早于交付、指向旧版或只告知他人均不能抵销承诺）" };
    }
    return { status: "skip", reason: "已核实主人明确通知原请求人同一结果，无需重复回复" };
  }

  if (claimsWaived || closingOrIgnored) {
    const obEvidence = matchedObligations.flatMap(ob => ob.evidence);
    const changeEvidence = reqChanges.flatMap(ch => ch.evidence);
    const explicitEvidence = [...obEvidence, ...changeEvidence];
    const waiverFacts = resolveCitedFacts(explicitEvidence.length > 0 ? explicitEvidence : decision.judgment.evidence, factIndex);
    const hasVerifiedWaiver = waiverFacts.some(f => isValidWaiverFact(f, original, factIndex, snapshot.rev, requestAt))
      || hasValidWithdrawIntent(snapshot.intents, original, factIndex, snapshot.rev);
    if (!hasVerifiedWaiver) {
      return { status: "clarify", reason: "拒绝草稿措辞或缺少可信依据不能自动视作无需回复，请改稿或向主人确认" };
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

  // 7. 准备输出拟稿计划：再次拦截主人已跨会话通知的旧稿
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
