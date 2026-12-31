import { environment, releaseEnvironment } from "../../packages/delivery/deploymentRead.ts";
import {
  MATTER_VERSION,
  type Address,
  type Basis,
  type ChatFact,
  type Decision,
  type DeliveryFact,
  type Evidence,
  type Fact,
  type FactKey,
  type Intent,
  type Obligation,
  type Watermark,
} from "../../matters/contracts.ts";

export type ReceiptFact = Extract<Fact, { kind: "receipt" }>;
export type DecisionChange = Decision["judgment"]["changes"][number];

export const nonEmpty = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

export function sameAddress(a: Address, b: Address): boolean {
  return a.source === b.source && a.accountKey === b.accountKey
    && a.chatKey === b.chatKey && a.recipientKey === b.recipientKey;
}

export function validAddress(address: Address | null | undefined): address is Address {
  return !!address && nonEmpty(address.source) && nonEmpty(address.accountKey)
    && nonEmpty(address.chatKey) && nonEmpty(address.recipientKey);
}

export function factSlotKey(key: Pick<FactKey, "source" | "accountKey" | "kind" | "nativeId">): string {
  return JSON.stringify([key.source, key.accountKey, key.kind, key.nativeId]);
}

export function factExactKey(key: FactKey): string {
  return JSON.stringify([key.source, key.accountKey, key.kind, key.nativeId, key.revision]);
}

export function watermarkKey(wm: Pick<Watermark, "source" | "accountKey" | "chatKey">): string {
  return JSON.stringify([wm.source, wm.accountKey, wm.chatKey]);
}

export function sameEvidenceBase(a: FactKey, b: FactKey): boolean {
  return a.source === b.source && a.accountKey === b.accountKey && a.kind === b.kind
    && a.nativeId === b.nativeId && a.revision === b.revision;
}

export function sameEvidence(a: Evidence, b: Evidence): boolean {
  return sameEvidenceBase(a, b) && (a.segmentId ?? undefined) === (b.segmentId ?? undefined);
}

export function cloneBasis(basis: Basis): Basis {
  return {
    v: basis.v,
    matterId: basis.matterId,
    rev: basis.rev,
    lastSeq: basis.lastSeq,
    decidedSeq: basis.decidedSeq,
    watermarks: basis.watermarks.map(w => ({ ...w })),
  };
}

export function indexWatermarks(list: readonly Watermark[]): Map<string, string> | null {
  const map = new Map<string, string>();
  for (const wm of list) {
    if (!nonEmpty(wm.source) || !nonEmpty(wm.accountKey) || !nonEmpty(wm.chatKey) || !nonEmpty(wm.version)) {
      return null;
    }
    const key = watermarkKey(wm);
    const existing = map.get(key);
    if (existing !== undefined && existing !== wm.version) return null;
    map.set(key, wm.version);
  }
  return map;
}

export function sameWatermarkMaps(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, version] of a) {
    if (b.get(key) !== version) return false;
  }
  return true;
}

function factIdentitySignature(fact: Fact): string {
  const base = [fact.actorKey, fact.chatKey, fact.origin, fact.ref, fact.unavailable ?? null];
  if (fact.kind === "chat") return JSON.stringify([...base, fact.direction, fact.recipientKey]);
  if (fact.kind === "receipt") return JSON.stringify([...base, fact.rev, fact.actionRef, fact.target, fact.state]);
  if (fact.kind === "draft") return JSON.stringify([...base, fact.rev, fact.target, fact.state]);
  if (fact.kind === "delivery") {
    return JSON.stringify([...base, fact.rev, fact.attemptRef, fact.environment, fact.commit, fact.servedVersion, fact.state]);
  }
  return JSON.stringify([...base, fact.grantRef, fact.purpose]);
}

function compareFactFreshness(a: Fact, aIndex: number, b: Fact, bIndex: number): number {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt - b.receivedAt;
  if (a.occurredAt !== b.occurredAt) return a.occurredAt - b.occurredAt;
  return aIndex - bIndex;
}

export type FactIndex = {
  byExact: Map<string, Fact>;
  bySlot: Map<string, { fact: Fact; index: number }[]>;
  latestBySlot: Map<string, Fact>;
};

export function indexFacts(facts: readonly Fact[]): FactIndex | string {
  const byExact = new Map<string, Fact>();
  const signatures = new Map<string, string>();
  const bySlot = new Map<string, { fact: Fact; index: number }[]>();

  for (let i = 0; i < facts.length; i++) {
    const fact = facts[i];
    if (fact.v !== MATTER_VERSION) return "会话事实的协议版本无效，无法核实回复依据";
    if (!nonEmpty(fact.source) || !nonEmpty(fact.accountKey) || !nonEmpty(fact.nativeId)
      || !nonEmpty(fact.revision) || !nonEmpty(fact.actorKey) || !nonEmpty(fact.ref)) {
      return "会话事实缺少稳定标识或来源引用，无法核实";
    }
    const exact = factExactKey(fact);
    const sig = factIdentitySignature(fact);
    const prevSig = signatures.get(exact);
    if (prevSig !== undefined && prevSig !== sig) return "同一来源事实出现冲突身份或状态，需先核实";
    signatures.set(exact, sig);
    byExact.set(exact, fact);

    const slot = factSlotKey(fact);
    const list = bySlot.get(slot);
    if (list) list.push({ fact, index: i });
    else bySlot.set(slot, [{ fact, index: i }]);
  }

  const latestBySlot = new Map<string, Fact>();
  for (const [slot, entries] of bySlot) {
    let best = entries[0];
    for (let i = 1; i < entries.length; i++) {
      if (compareFactFreshness(entries[i].fact, entries[i].index, best.fact, best.index) > 0) best = entries[i];
    }
    const tied = entries.filter(e => e.fact.receivedAt === best.fact.receivedAt && e.fact.occurredAt === best.fact.occurredAt);
    const unavailable = tied.find(e => e.fact.unavailable);
    if (unavailable) {
      latestBySlot.set(slot, unavailable.fact);
      continue;
    }
    const unknownReceipt = tied.find(e => e.fact.kind === "receipt" && e.fact.state === "unknown");
    latestBySlot.set(slot, unknownReceipt ? unknownReceipt.fact : best.fact);
  }

  return { byExact, bySlot, latestBySlot };
}

export function latestReceiptsForTarget(index: FactIndex, original: Address, currentRev: number): ReceiptFact[] {
  const byAction = new Map<string, { fact: ReceiptFact; index: number }[]>();
  for (const entries of index.bySlot.values()) {
    const slotLatest = index.latestBySlot.get(factSlotKey(entries[0].fact));
    if (!slotLatest || slotLatest.kind !== "receipt") continue;
    const isRelevant = sameAddress(slotLatest.target, original)
      || (slotLatest.rev === currentRev && slotLatest.target.source === original.source
        && slotLatest.target.accountKey === original.accountKey && slotLatest.target.chatKey === original.chatKey);
    if (!isRelevant) continue;
    const key = JSON.stringify([slotLatest.source, slotLatest.accountKey, slotLatest.actionRef]);
    const idx = entries.find(e => e.fact === slotLatest)?.index ?? 0;
    const list = byAction.get(key);
    if (list) list.push({ fact: slotLatest, index: idx });
    else byAction.set(key, [{ fact: slotLatest, index: idx }]);
  }

  const latest: ReceiptFact[] = [];
  for (const entries of byAction.values()) {
    let best = entries[0];
    for (let i = 1; i < entries.length; i++) {
      if (compareFactFreshness(entries[i].fact, entries[i].index, best.fact, best.index) > 0) best = entries[i];
    }
    const tiedUnknown = entries.find(e =>
      e.fact.receivedAt === best.fact.receivedAt && e.fact.occurredAt === best.fact.occurredAt
      && (e.fact.state === "unknown" || !!e.fact.unavailable));
    latest.push(tiedUnknown ? tiedUnknown.fact : best.fact);
  }
  return latest;
}

export type ObligationScope = {
  obligation: Obligation | null;
  changes: readonly DecisionChange[];
  currentRev: number;
  requestAt: number | null;
  obSlots: Set<string>;
  notifyReceiptSlots: Set<string>;
  otherBoundSlots: Set<string>;
  otherExplicitReceiptSlots: Set<string>;
  nonNotifyChatSlots: Set<string>;
  otherTargetObligationsCount: number;
  obDeliveries: DeliveryFact[];
  judgmentExtraDeliveries: DeliveryFact[];
  hasUnboundDeliveryBaseline: boolean;
  obCommits: Set<string>;
  possibleCurrentCommits: Set<string>;
  nonSelfCommits: Set<string>;
  confirmedOtherCommits: Set<string>;
  obResultAt: number | null;
};

export function changesForObligation(
  reqChanges: readonly DecisionChange[],
  obligation: Obligation | null,
  matchedCount: number,
): DecisionChange[] {
  if (!obligation) return [...reqChanges];
  return reqChanges.filter(ch =>
    ch.obligationId === obligation.id || (ch.obligationId === undefined && matchedCount === 1));
}

export function buildObligationScope(
  index: FactIndex,
  decision: Decision,
  request: Evidence,
  obligation: Obligation | null,
  reqChanges: readonly DecisionChange[],
  matchedCount: number,
  original: Address,
  currentRev: number,
  requestAt: number | null,
): ObligationScope {
  const changes = changesForObligation(reqChanges, obligation, matchedCount);
  const obSlots = new Set<string>();
  if (obligation) for (const ev of obligation.evidence) obSlots.add(factSlotKey(ev));
  for (const ch of changes) for (const ev of ch.evidence) obSlots.add(factSlotKey(ev));

  const notifyReceiptSlots = new Set<string>();
  const nonNotifyChatSlots = new Set<string>();
  for (const ch of changes) {
    if (ch.proposal === "respond" || ch.proposal === "defer" || ch.proposal === "promise") {
      for (const ev of ch.evidence) nonNotifyChatSlots.add(factSlotKey(ev));
    }
  }
  for (const ch of changes) {
    if (ch.proposal === "notify" && nonEmpty(ch.purpose)) {
      for (const ev of ch.evidence) {
        const slot = factSlotKey(ev);
        notifyReceiptSlots.add(slot);
        nonNotifyChatSlots.delete(slot);
      }
    }
    if (ch.proposal === "waive") {
      for (const ev of ch.evidence) nonNotifyChatSlots.delete(factSlotKey(ev));
    }
  }

  // 同消息整条无责任、无分句的变更（或同请求无 obligationId 变更）归属不清，
  // 即使被另一分句普通引用也不得归入 otherBoundSlots/otherExplicitReceiptSlots，避免掩盖 unknown/未绑定回执。
  const wholeMessageUnboundSlots = new Set<string>();
  for (const ch of decision.judgment.changes) {
    if (changes.includes(ch)) continue;
    if (ch.obligationId === undefined
      && (sameEvidence(ch.request, request)
        || (ch.request.segmentId === undefined && sameEvidenceBase(ch.request, request)))) {
      for (const ev of ch.evidence) wholeMessageUnboundSlots.add(factSlotKey(ev));
    }
  }

  const otherBoundSlots = new Set<string>();
  const otherExplicitReceiptSlots = new Set<string>();
  let otherTargetObligationsCount = 0;
  for (const otherOb of decision.obligations) {
    if (obligation && otherOb.id === obligation.id) continue;
    if (sameAddress(otherOb.beneficiary, original)) otherTargetObligationsCount++;
    for (const ev of otherOb.evidence) {
      const slot = factSlotKey(ev);
      if (!obSlots.has(slot) && !wholeMessageUnboundSlots.has(slot)) otherBoundSlots.add(slot);
    }
  }
  for (const ch of decision.judgment.changes) {
    if (changes.includes(ch)) continue;
    if (ch.obligationId === undefined
      && (sameEvidence(ch.request, request)
        || (ch.request.segmentId === undefined && sameEvidenceBase(ch.request, request)))) {
      continue;
    }
    const isExplicitOtherNotify = ch.proposal === "notify" && nonEmpty(ch.purpose);
    for (const ev of ch.evidence) {
      const slot = factSlotKey(ev);
      if (!obSlots.has(slot) && !wholeMessageUnboundSlots.has(slot)) {
        otherBoundSlots.add(slot);
        if (isExplicitOtherNotify) otherExplicitReceiptSlots.add(slot);
      }
    }
  }

  const allDeliveries: DeliveryFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (fact.kind === "delivery" && !fact.unavailable) allDeliveries.push(fact);
  }

  const obDeliveries: DeliveryFact[] = [];
  const addDeliveries = (evList: readonly Evidence[]) => {
    for (const ev of evList) {
      const latest = index.latestBySlot.get(factSlotKey(ev));
      if (latest && latest.kind === "delivery" && !latest.unavailable && !obDeliveries.includes(latest)) {
        obDeliveries.push(latest);
      }
    }
  };
  if (obligation) addDeliveries(obligation.evidence);
  for (const ch of changes) addDeliveries(ch.evidence);
  // decision.judgment.evidence 中未显式绑定到本责任或本责任变更的交付，
  // 无论是否存在责任行，一律放入 judgmentExtraDeliveries，绝不混入 obDeliveries 篡改通知基准或覆盖失败。
  const judgmentExtraDeliveries: DeliveryFact[] = [];
  for (const ev of decision.judgment.evidence) {
    const slot = factSlotKey(ev);
    if (otherBoundSlots.has(slot)) continue;
    const latest = index.latestBySlot.get(slot);
    if (!latest || latest.kind !== "delivery" || latest.unavailable || latest.rev !== currentRev) continue;
    if (obDeliveries.includes(latest) || judgmentExtraDeliveries.includes(latest)) continue;
    judgmentExtraDeliveries.push(latest);
  }

  const hasUnboundDeliveryBaseline = obDeliveries.length === 0 && judgmentExtraDeliveries.length > 0;

  const obDeliverySet = new Set(obDeliveries);
  const obSucceeded = obDeliveries.filter(d => d.rev === currentRev && d.state === "succeeded");
  const obCommits = new Set<string>();
  for (const d of obSucceeded) {
    if (nonEmpty(d.commit)) obCommits.add(d.commit);
    if (nonEmpty(d.servedVersion)) obCommits.add(d.servedVersion);
  }

  // 分开核验通知（防漏回）与拦截旧稿（防重复）：
  // 1) nonSelfCommits：所有非本责任当前版本交付的提交号（含未绑定 B），用于正向核验通知时拦截误引他项提交号；
  // 2) possibleCurrentCommits：本责任成功提交号 + 未归属其他责任的当前版本交付提交号；
  // 3) confirmedOtherCommits：仅明确旧版或明确归属其他责任、且不与 possibleCurrentCommits 重合的提交号，
  //    用于拦截旧稿时避免把共享提交号的当前通知误当作旧版过滤掉。
  const possibleCurrentCommits = new Set<string>(obCommits);
  for (const d of allDeliveries) {
    if (d.rev === currentRev && !otherBoundSlots.has(factSlotKey(d))) {
      if (nonEmpty(d.commit)) possibleCurrentCommits.add(d.commit);
      if (nonEmpty(d.servedVersion)) possibleCurrentCommits.add(d.servedVersion);
    }
  }

  const nonSelfCommits = new Set<string>();
  const confirmedOtherCommits = new Set<string>();
  for (const d of allDeliveries) {
    if (obDeliverySet.has(d) && d.rev === currentRev) continue;
    if (nonEmpty(d.commit) && !obCommits.has(d.commit)) nonSelfCommits.add(d.commit);
    if (nonEmpty(d.servedVersion) && !obCommits.has(d.servedVersion)) nonSelfCommits.add(d.servedVersion);
    const isOlderRev = d.rev < currentRev;
    const isOtherObligation = otherBoundSlots.has(factSlotKey(d));
    if (!isOlderRev && !isOtherObligation) continue;
    if (nonEmpty(d.commit) && !possibleCurrentCommits.has(d.commit)) confirmedOtherCommits.add(d.commit);
    if (nonEmpty(d.servedVersion) && !possibleCurrentCommits.has(d.servedVersion)) confirmedOtherCommits.add(d.servedVersion);
  }

  const obResultAt = obSucceeded.length > 0
    ? Math.max(...obSucceeded.map(d => d.occurredAt))
    : obDeliveries.length > 0
      ? Math.max(...obDeliveries.map(d => d.occurredAt))
      : requestAt;

  return {
    obligation, changes, currentRev, requestAt, obSlots, notifyReceiptSlots, otherBoundSlots, otherExplicitReceiptSlots,
    nonNotifyChatSlots, otherTargetObligationsCount, obDeliveries, judgmentExtraDeliveries, hasUnboundDeliveryBaseline,
    obCommits, possibleCurrentCommits, nonSelfCommits, confirmedOtherCommits, obResultAt,
  };
}

function mentionsCommit(text: string, commit: string): boolean {
  const lower = text.toLowerCase();
  const full = commit.trim().toLowerCase();
  return lower.includes(full) || (full.length >= 7 && lower.includes(full.slice(0, 7)));
}

export function mentionsAnyCommit(text: string, commits: Set<string>): boolean {
  for (const c of commits) if (mentionsCommit(text, c)) return true;
  return false;
}

export function targetsOriginalRequester(fact: ChatFact, original: Address, index: FactIndex): boolean {
  if (fact.source !== original.source || fact.accountKey !== original.accountKey) return false;
  if (fact.recipientKey === original.recipientKey) return true;
  if (fact.recipientKey === null && fact.replyTo) {
    const replied = index.byExact.get(factExactKey(fact.replyTo)) ?? index.latestBySlot.get(factSlotKey(fact.replyTo));
    if (replied && replied.kind === "chat" && !replied.unavailable
      && replied.source === original.source && replied.accountKey === original.accountKey
      && replied.actorKey === original.recipientKey) {
      return true;
    }
  }
  return false;
}

export function isObligationSentReceipt(receipt: ReceiptFact, original: Address, scope: ObligationScope): boolean {
  if (scope.hasUnboundDeliveryBaseline) return false;
  if (receipt.unavailable || receipt.state !== "sent" || receipt.rev !== scope.currentRev) return false;
  if (!sameAddress(receipt.target, original)) return false;
  if (scope.obResultAt !== null && receipt.occurredAt < scope.obResultAt) return false;
  if (scope.requestAt !== null && receipt.occurredAt <= scope.requestAt) return false;
  const slot = factSlotKey(receipt);
  if (scope.nonNotifyChatSlots.has(slot)) return false;
  return scope.notifyReceiptSlots.has(slot);
}

export function hasAmbiguousSentReceipt(receipts: readonly ReceiptFact[], original: Address, scope: ObligationScope): boolean {
  return receipts.some(r => {
    if (r.unavailable || r.state !== "sent" || r.rev !== scope.currentRev || !sameAddress(r.target, original)) return false;
    if (scope.obResultAt !== null && r.occurredAt < scope.obResultAt) return false;
    if (scope.requestAt !== null && r.occurredAt <= scope.requestAt) return false;
    const slot = factSlotKey(r);
    return !scope.notifyReceiptSlots.has(slot) && !scope.otherBoundSlots.has(slot) && !scope.nonNotifyChatSlots.has(slot);
  });
}

function isPostDeliveryOwnerChatToRequester(fact: Fact, original: Address, index: FactIndex, scope: ObligationScope): fact is ChatFact {
  if (fact.kind !== "chat") return false;
  const latest = index.latestBySlot.get(factSlotKey(fact));
  if (!latest || latest.unavailable || fact.unavailable) return false;
  if (fact.direction !== "outgoing" || (fact.origin !== "owner" && fact.origin !== "delegated")) return false;
  if (!targetsOriginalRequester(fact, original, index)) return false;
  if (scope.obResultAt !== null && fact.occurredAt < scope.obResultAt) return false;
  if (scope.requestAt !== null && fact.occurredAt <= scope.requestAt) return false;
  return nonEmpty(fact.text);
}

/**
 * 核实主脑对本责任的“已通知”判断：不靠自然语言关键词或正文提交号单独推定，
 * 只核对身份、时序、责任归属、产物提交号无冲突，以及主脑对本责任的明确 notify 依据。
 */
export function isVerifiedNotificationForScope(index: FactIndex, original: Address, scope: ObligationScope): boolean {
  if (scope.hasUnboundDeliveryBaseline) return false;
  const notifyChanges = scope.changes.filter(ch => ch.proposal === "notify" && nonEmpty(ch.purpose));
  const notifyChangeSlots = new Set<string>();
  for (const ch of notifyChanges) for (const ev of ch.evidence) notifyChangeSlots.add(factSlotKey(ev));

  const candidateEv = [
    ...(scope.obligation ? scope.obligation.evidence : []),
    ...notifyChanges.flatMap(ch => ch.evidence),
  ];
  const candidates = resolveCitedFacts(candidateEv, index);
  return candidates.some(fact => {
    const slot = factSlotKey(fact);
    if (fact.kind === "receipt") return isObligationSentReceipt(fact, original, scope);
    if (!isPostDeliveryOwnerChatToRequester(fact, original, index, scope)) return false;
    if (scope.nonNotifyChatSlots.has(slot)) return false;
    if (scope.otherBoundSlots.has(slot) && !notifyChangeSlots.has(slot)) return false;

    // 通知写明的目标环境与本次部署冲突时，不能仅凭主脑归属免回。
    // 沿用交付核验对环境别名、来源分支和禁止项的处理。环境相同本身仍不能证明已通知。
    const stated = releaseEnvironment(fact.text);
    if (stated && scope.obDeliveries.some(d => d.rev === scope.currentRev && d.state === "succeeded" &&
        !d.mode && environment(d.environment) !== stated)) return false;
    const citesObCommit = mentionsAnyCommit(fact.text, scope.obCommits);
    if (mentionsAnyCommit(fact.text, scope.nonSelfCommits) && !citesObCommit) return false;

    return notifyChangeSlots.has(slot);
  });
}

/**
 * 查找交付后主人发给原请求人、且尚未被主脑归属到其他责任或非通知用途（respond/defer/promise）的消息。
 * 归属不清保留未决，不放行旧稿也不猜测已通知。
 */
export function findUnaccountedPostDeliveryOwnerChats(index: FactIndex, original: Address, scope: ObligationScope): ChatFact[] {
  const blocking: ChatFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (!isPostDeliveryOwnerChatToRequester(fact, original, index, scope)) continue;
    const slot = factSlotKey(fact);
    if (scope.nonNotifyChatSlots.has(slot)) continue;
    if (scope.otherBoundSlots.has(slot)) continue;
    const citesPossibleCurrentCommit = mentionsAnyCommit(fact.text, scope.possibleCurrentCommits);
    if (mentionsAnyCommit(fact.text, scope.confirmedOtherCommits) && !citesPossibleCurrentCommit) continue;
    blocking.push(fact);
  }
  return blocking;
}

/**
 * 核实免回依据：仅接受可核实的 withdraw 意图、已核实的同责任通知/sent 回执，
 * 或主脑对本责任明确提出 proposal="waive" 且引用了主人/原请求人有效发言。
 */
export function isVerifiedWaiverForScope(
  intents: readonly Intent[],
  index: FactIndex,
  original: Address,
  scope: ObligationScope,
): boolean {
  if (hasValidWithdrawIntent(intents, original, index, scope.currentRev)) return true;
  if (isVerifiedNotificationForScope(index, original, scope)) return true;

  const waiveChanges = scope.changes.filter(ch => ch.proposal === "waive" && nonEmpty(ch.purpose));
  if (waiveChanges.length === 0) return false;

  const waiveFacts = resolveCitedFacts(waiveChanges.flatMap(ch => ch.evidence), index);
  return waiveFacts.some(fact => {
    const slot = factSlotKey(fact);
    const latest = index.latestBySlot.get(slot);
    if (!latest || latest.unavailable || fact.unavailable) return false;
    if (fact.kind === "receipt") return isObligationSentReceipt(fact, original, scope);
    if (fact.kind !== "chat") return false;
    if (fact.source !== original.source || fact.accountKey !== original.accountKey) return false;
    if (scope.requestAt !== null && fact.occurredAt <= scope.requestAt) return false;
    if (scope.nonNotifyChatSlots.has(slot)) return false;
    if (scope.otherBoundSlots.has(slot) && !scope.obSlots.has(slot)) return false;

    const isOwner = fact.origin === "owner";
    const isRequester = fact.origin === "other" && fact.direction === "incoming" && fact.actorKey === original.recipientKey;
    return (isOwner || isRequester) && nonEmpty(fact.text);
  });
}

export function hasValidWithdrawIntent(
  intents: readonly Intent[],
  original: Address,
  index: FactIndex,
  currentRev: number,
): boolean {
  for (let i = intents.length - 1; i >= 0; i--) {
    const intent = intents[i];
    if (intent.rev > currentRev) continue;
    if (intent.operation === "adopt" || intent.operation === "resume") return false;
    if (intent.operation !== "withdraw") continue;
    if (intent.proposerKey !== original.accountKey && intent.proposerKey !== original.recipientKey) continue;
    const basisFact = index.latestBySlot.get(factSlotKey(intent.basis));
    if (!basisFact || basisFact.unavailable) return false;
    return true;
  }
  return false;
}

export function checkUnresolvedIntents(intents: readonly Intent[], currentRev: number): "pause" | "suggest" | null {
  let paused = false;
  let suggested = false;
  for (const intent of intents) {
    if (intent.operation === "pause" && intent.rev >= currentRev) paused = true;
    if (intent.operation === "resume" && intent.rev >= currentRev) paused = false;
    if (intent.operation === "suggest" && intent.rev >= currentRev) suggested = true;
    if ((intent.operation === "adopt" || intent.operation === "withdraw") && intent.rev >= currentRev) suggested = false;
  }
  if (paused) return "pause";
  if (suggested) return "suggest";
  return null;
}

export function resolveCitedFacts(evidences: readonly Evidence[], index: FactIndex): Fact[] {
  const out: Fact[] = [];
  const seen = new Set<string>();
  for (const ev of evidences) {
    const key = factExactKey(ev);
    if (seen.has(key)) continue;
    seen.add(key);
    const fact = index.byExact.get(key) ?? index.latestBySlot.get(factSlotKey(ev));
    if (fact) out.push(fact);
  }
  return out;
}
