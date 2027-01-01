import { mayClarify } from "../../matters/draftScope.ts";
import { belongs } from "../../matters/binding.ts";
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
  findUnaccountedPostDeliveryOwnerChats,
  hasAmbiguousSentReceipt,
  indexFacts,
  indexWatermarks,
  isObligationSentReceipt,
  isVerifiedNotificationForScope,
  isVerifiedWaiverForScope,
  latestReceiptsForTarget,
  nonEmpty,
  resolveCitedFacts,
  sameAddress,
  sameEvidence,
  sameEvidenceBase,
  sameWatermarkMaps,
  validAddress,
  watermarkKey,
  type FactIndex,
  type ObligationScope,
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

function hasLaterSameDeliverySuccess(candidate: DeliveryFact, boundActive: readonly DeliveryFact[]): boolean {
  const envUpper = candidate.environment.trim().toUpperCase();
  return boundActive.some(ok =>
    ok.state === "succeeded"
    && ok.rev === candidate.rev
    && ok.environment.trim().toUpperCase() === envUpper
    && ok.occurredAt > candidate.occurredAt);
}

/**
 * 核对本责任交付轨：
 * 1) 只有可核实同一责任、同一版本与同一环境的后续成功（occurredAt 严格更晚）才可覆盖旧失败；
 * 2) judgment.evidence 中未归属的交付只做失败/待定/未知拦截，绝不覆盖本责任失败或推迟通知基准。
 */
function checkScopeDeliveryDowngrade(
  factIndex: FactIndex,
  scope: ObligationScope,
  claimsDelivered: boolean,
): "reconcile" | "stale" | null {
  const boundTrack: DeliveryFact[] = [];
  const seenSlots = new Set<string>();
  const addBound = (d: DeliveryFact) => {
    const slot = factSlotKey(d);
    if (seenSlots.has(slot)) return;
    seenSlots.add(slot);
    boundTrack.push(d);
  };

  for (const d of scope.obDeliveries) {
    const latest = factIndex.latestBySlot.get(factSlotKey(d));
    if (!latest || latest.kind !== "delivery" || latest.unavailable) continue;
    addBound(latest);
    if (latest.rev === scope.currentRev) {
      for (const other of factIndex.latestBySlot.values()) {
        if (other.kind !== "delivery" || other.unavailable || other === latest) continue;
        if (other.rev !== scope.currentRev) continue;
        if (other.attemptRef === latest.attemptRef || scope.obSlots.has(factSlotKey(other))) {
          addBound(other);
        }
      }
    }
  }

  const currentBound = boundTrack.filter(d => d.rev === scope.currentRev);
  const boundActive = currentBound.length > 0 ? currentBound : boundTrack;
  const mustGuardSuccess = claimsDelivered || scope.obligation === null;
  let hasBlockingFailOrPending = false;

  for (const d of boundActive) {
    if (d.state === "succeeded") continue;
    if (hasLaterSameDeliverySuccess(d, boundActive)) continue;
    if (d.state === "unknown") return "reconcile";
    if (mustGuardSuccess && (d.state === "failed" || d.state === "pending")) {
      hasBlockingFailOrPending = true;
    }
  }

  for (const extra of scope.judgmentExtraDeliveries) {
    const latest = factIndex.latestBySlot.get(factSlotKey(extra));
    if (!latest || latest.kind !== "delivery" || latest.unavailable || latest.state === "succeeded") continue;
    if (hasLaterSameDeliverySuccess(latest, boundActive)) continue;
    if (latest.state === "unknown") return "reconcile";
    if (mustGuardSuccess && (latest.state === "failed" || latest.state === "pending")) {
      hasBlockingFailOrPending = true;
    }
  }

  return hasBlockingFailOrPending ? "stale" : null;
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

  // 2. 严格匹配 segmentId 选定责任与变更，逐责任建立作用域，优先拦截未知回执与未知交付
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

  const scopes: ObligationScope[] = matchedObligations.length > 0
    ? matchedObligations.map(ob =>
      buildObligationScope(factIndex, decision, request, ob, reqChanges, matchedObligations.length, original, snapshot.rev, requestAt))
    : [buildObligationScope(factIndex, decision, request, null, reqChanges, 0, original, snapshot.rev, requestAt)];

  const receipts = latestReceiptsForTarget(factIndex, original, snapshot.rev);
  const relevantReceipts = receipts.filter(r => {
    const slot = factSlotKey(r);
    return scopes.some(s => s.obSlots.has(slot) || !s.otherExplicitReceiptSlots.has(slot));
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
    if (decision.judgment.changes.length > 0 && reqChanges.length === 0) {
      return { status: "clarify", reason: "当前决定的变更记录未覆盖该请求或分段，禁止用通用证据套用" };
    }
    if (decision.judgment.changes.length === 0) {
      if (request.segmentId !== undefined && !decision.judgment.evidence.some(ev => sameEvidence(ev, request))) {
        return { status: "clarify", reason: "缺少针对当前分段请求的明确依据，禁止用通用证据套用" };
      }
      if (request.segmentId === undefined
        && decision.judgment.evidence.some(ev => sameEvidenceBase(ev, request) && ev.segmentId !== undefined)) {
        return { status: "clarify", reason: "当前决定仅针对该消息的具体分段，缺少明确分段标识" };
      }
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

  // 5. 版本、序号、水位与修订新鲜度校验 (stale)
  if (decision.basis.rev !== snapshot.rev) {
    return { status: "stale", reason: "需求范围版本已变化，旧决定已过期，需重新判断" };
  }
  if (decision.basis.lastSeq !== snapshot.lastSeq || decision.basis.decidedSeq < snapshot.lastSeq || decision.pendingSeqs.length > 0) {
    return { status: "stale", reason: "事项已有未处理的新事件，旧决定或旧草稿已失效，请重新判断" };
  }
  if (!sameWatermarkMaps(decisionWms, convWms) || !sameWatermarkMaps(snapshotWms, convWms)) {
    return { status: "stale", reason: "相关会话水位已变化，旧决定或旧草稿已失效，请重新判断" };
  }
  if (conversation.draft && draftWms) {
    const db = conversation.draft.basis;
    if (db.rev !== snapshot.rev || db.lastSeq !== snapshot.lastSeq || db.decidedSeq < snapshot.lastSeq
      || !sameWatermarkMaps(draftWms, convWms)) {
      return { status: "stale", reason: "草稿所依据的版本或会话水位已过期，旧稿不能继续发送" };
    }
  }
  if (reqLatestFact && reqLatestFact.revision !== request.revision) {
    return { status: "stale", reason: "原请求消息已有新修订，旧草稿已失效，请重新判断" };
  }
  if (hasRevisedCitedEvidence) {
    return { status: "stale", reason: "决定所依据的证据已有新修订，旧草稿已失效，请重新判断" };
  }

  // 6. 主脑判断、事项状态及逐责任核验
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

  const closingOrIgnored = snapshot.state === "cancelled" || snapshot.state === "closed"
    || decision.judgment.next.kind === "close" || decision.judgment.choice === "ignore";

  const openScopes: ObligationScope[] = [];
  for (const scope of scopes) {
    const ob = scope.obligation;
    const sent = receipts.some(r => isObligationSentReceipt(r, original, scope));
    const claimsNotified = ob?.progress === "notified" || scope.changes.some(ch => ch.proposal === "notify");
    const claimsWaived = ob?.progress === "waived" || scope.changes.some(ch => ch.proposal === "waive");

    if (claimsNotified) {
      if (!sent && !isVerifiedNotificationForScope(factIndex, original, scope)) {
        if (hasAmbiguousSentReceipt(receipts, original, scope)) {
          return { status: "reconcile", reason: "存在交付后未绑定明确通知用途的已发回执，归属不清，请先对账核实" };
        }
        return { status: "clarify", reason: "缺少与当前责任和结果绑定的有效通知证据，不能抵销承诺" };
      }
      continue;
    }
    if (claimsWaived) {
      if (!sent && !isVerifiedWaiverForScope(snapshot.intents, factIndex, original, scope)) {
        return { status: "clarify", reason: "缺少主脑对当前责任的明确免回判断或可信依据，不能直接略过回复" };
      }
      continue;
    }
    if (sent) continue;
    openScopes.push(scope);
  }

  // 所有匹配责任均已核实通知、免回或已发回执 -> skip 防重
  if (openScopes.length === 0) {
    return { status: "skip", reason: "当前请求下的全部责任均已有可信通知、免回或发送回执，无需重复回复" };
  }

  // 仍有未决责任却试图关单/忽略 -> 逐责任核验是否具备有效撤回/免回依据
  if (closingOrIgnored) {
    const allWaived = openScopes.every(scope => isVerifiedWaiverForScope(snapshot.intents, factIndex, original, scope));
    if (!allWaived) {
      return { status: "clarify", reason: "仍有未兑现回复责任且缺少可信免回或通知依据，不能直接略过" };
    }
    return { status: "skip", reason: "已有可信依据确认无需回复，略过本次拟稿" };
  }

  // 仅对仍未决的责任核查交付降级、未归属已发回执和交付后主人发言
  for (const scope of openScopes) {
    const claimsDelivered = scope.obligation?.progress === "delivered"
      || scope.changes.some(ch => ch.proposal === "deliver");
    if (decision.judgment.next.kind === "reply" || conversation.draft) {
      const downgrade = checkScopeDeliveryDowngrade(factIndex, scope, claimsDelivered);
      if (downgrade === "reconcile") {
        return { status: "reconcile", reason: "对应交付尝试的最新结果未知，请先对账核实" };
      }
      if (downgrade === "stale") {
        return { status: "stale", reason: "对应部署状态已变为失败或待定，旧成功草稿不能继续发送" };
      }
    }
    if (hasAmbiguousSentReceipt(receipts, original, scope)) {
      return { status: "reconcile", reason: "存在交付后未绑定具体责任或用途的已发回执，归属不清，请先对账核实" };
    }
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

  // 7. 拟稿前最终保护：拦截未归属的交付后主人发言，避免重复通知
  for (const scope of openScopes) {
    const blockingChats = findUnaccountedPostDeliveryOwnerChats(factIndex, original, scope);
    if (blockingChats.length > 0) {
      return {
        status: "stale",
        reason: "交付后主人已向原请求人发言且尚未归属到本责任的明确用途，旧草稿不能直接放行，请交主脑重新判断",
      };
    }
  }

  if (!conversation.draft || !nonEmpty(conversation.draft.text)) {
    return { status: "clarify", reason: "缺少主脑拟好的回复正文，不能伪造回复内容" };
  }

  // 普通问答核对原请求和分句。交付通知还必须核对具体尝试和版本。
  const bindings = conversation.draft.bindings;
  if (bindings !== undefined) {
    const valid = bindings.length && new Set(bindings.map(b => b.obligationId)).size === bindings.length &&
      bindings.every(b => openScopes.some(({ obligation: o }) => {
        if (!o || o.id !== b.obligationId || b.rev !== snapshot.rev || !sameEvidence(o.request,b.request)) return false;
        if (b.purpose === "clarify") return mayClarify(conversation.draft!.text, o, snapshot.obligations, bindings.length);
        if (b.purpose === "answer" || b.purpose === "respond") return !o.target && ["pending","responded"].includes(o.progress)
          && !o.evidence.some(e => e.kind === "delivery");
        return o.progress === "delivered" && belongs(b, o, snapshot.rev, conversation.facts);
      }));
    if (!valid) return { status: "clarify", reason: "草稿与待通知的责任、请求分句或交付版本不一致" };
    return { status: "draft", text: conversation.draft.text, basis: cloneBasis(decision.basis),
      target: { ...original }, request: { ...request }, bindings: structuredClone(bindings) };
  }
  // 旧版草稿没有责任绑定。
  // 只要请求带 segmentId（即便仅余单责任）、或同事项同目标存在多责任/多段变更，均无法证明草稿归属，
  // 统一 clarify 拦稿，不猜正文也不按责任数量确权。
  const hasOtherSnapshotTargetOb = snapshot.obligations.some(ob =>
    sameAddress(ob.beneficiary, original) && !matchedObligations.some(m => m.id === ob.id));
  const hasOtherSegmentChange = decision.judgment.changes.some(ch =>
    !reqChanges.includes(ch) && sameEvidenceBase(ch.request, request));
  if (request.segmentId !== undefined
    || scopes.length > 1
    || openScopes.some(s => s.otherTargetObligationsCount > 0)
    || hasOtherSnapshotTargetOb
    || hasOtherSegmentChange) {
    return {
      status: "clarify",
      reason: "当前请求涉及分句或同目标多责任，但草稿缺少分段与责任绑定，无法核实草稿归属，禁止放行",
    };
  }

  return {
    status: "draft",
    target: { ...original },
    text: conversation.draft.text,
    basis: cloneBasis(decision.basis),
    request: { ...request },
  };
};
