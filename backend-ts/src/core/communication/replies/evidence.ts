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

const CLAUSE_SPLIT_RE = /[，,。；;！!？?\n]+/;
const CLAUSE_NOT_DONE_RE = /(还没|尚未|还未|未部署|未上线|未发布|晚点给你|稍后给你|晚点发|稍后发|正在部署)/i;
const RESULT_DONE_RE = /(已部署|部署好|部署完成|已上线|上线了|已发布|已更新|已完成|deployed|released|updated)/i;
const FAIL_NOTIFY_RE = /(部署失败|发布失败|deploy failed|release failed)/i;
const OLD_VERSION_RE = /(旧版|上一版|old version)/i;
const WAIVER_BLOCK_RE = /([?？]|催|回复一下|回我|改.*再发|改.*措辞|重拟|重写)/i;
const WAIVER_EXPLICIT_RE = /(不用.{0,4}回|无需.{0,4}回|不必.{0,4}回|别回|免回|取消|作废|当面|no need to reply|cancel)/i;
const KNOWN_ENVS = ["DEV", "TEST", "STAGING", "PRE", "UAT", "PROD"] as const;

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
  currentRev: number;
  requestAt: number | null;
  matchedSlots: Set<string>;
  otherBoundSlots: Set<string>;
  otherTargetObligationsCount: number;
  obDeliveries: DeliveryFact[];
  obSucceededDeliveries: DeliveryFact[];
  obFailedDeliveries: DeliveryFact[];
  obCommits: Set<string>;
  obEnvs: Set<string>;
  otherCommits: Set<string>;
  otherEnvs: Set<string>;
  obResultAt: number | null;
};

export function buildObligationScope(
  index: FactIndex,
  decision: Decision,
  matchedObligations: readonly Obligation[],
  reqChanges: Decision["judgment"]["changes"],
  original: Address,
  currentRev: number,
  requestAt: number | null,
): ObligationScope {
  const matchedIds = new Set(matchedObligations.map(ob => ob.id));
  const matchedSlots = new Set<string>();
  for (const ob of matchedObligations) for (const ev of ob.evidence) matchedSlots.add(factSlotKey(ev));
  for (const ch of reqChanges) for (const ev of ch.evidence) matchedSlots.add(factSlotKey(ev));

  const otherBoundSlots = new Set<string>();
  let otherTargetObligationsCount = 0;
  for (const ob of decision.obligations) {
    if (matchedIds.has(ob.id)) continue;
    if (sameAddress(ob.beneficiary, original)) otherTargetObligationsCount++;
    for (const ev of ob.evidence) {
      const slot = factSlotKey(ev);
      if (!matchedSlots.has(slot)) otherBoundSlots.add(slot);
    }
  }
  for (const ch of decision.judgment.changes) {
    if (reqChanges.includes(ch)) continue;
    for (const ev of ch.evidence) {
      const slot = factSlotKey(ev);
      if (!matchedSlots.has(slot)) otherBoundSlots.add(slot);
    }
  }

  const allDeliveries: DeliveryFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (fact.kind === "delivery" && !fact.unavailable) allDeliveries.push(fact);
  }

  const citedDeliveries: DeliveryFact[] = [];
  const addDeliveryFromEv = (evList: readonly Evidence[]) => {
    for (const ev of evList) {
      const latest = index.latestBySlot.get(factSlotKey(ev));
      if (latest && latest.kind === "delivery" && !latest.unavailable && !citedDeliveries.includes(latest)) {
        citedDeliveries.push(latest);
      }
    }
  };
  for (const ob of matchedObligations) addDeliveryFromEv(ob.evidence);
  for (const ch of reqChanges) addDeliveryFromEv(ch.evidence);
  if (citedDeliveries.length === 0) addDeliveryFromEv(decision.judgment.evidence);

  const obDeliveries = citedDeliveries.length > 0
    ? citedDeliveries
    : allDeliveries.filter(d => d.rev === currentRev && !otherBoundSlots.has(factSlotKey(d)));
  const obDeliverySet = new Set(obDeliveries);
  const obSucceededDeliveries = obDeliveries.filter(d => d.rev === currentRev && d.state === "succeeded");
  const obFailedDeliveries = obDeliveries.filter(d => d.rev === currentRev && d.state === "failed");

  const obCommits = new Set<string>();
  const obEnvs = new Set<string>();
  for (const d of obSucceededDeliveries) {
    if (nonEmpty(d.commit)) obCommits.add(d.commit);
    if (nonEmpty(d.servedVersion)) obCommits.add(d.servedVersion);
  }
  for (const d of obDeliveries) {
    if (d.rev === currentRev && nonEmpty(d.environment)) obEnvs.add(d.environment.trim().toUpperCase());
  }

  const otherCommits = new Set<string>();
  const otherEnvs = new Set<string>(KNOWN_ENVS.filter(e => !obEnvs.has(e)));
  for (const d of allDeliveries) {
    if (obDeliverySet.has(d) && d.rev === currentRev) continue;
    if (nonEmpty(d.commit) && !obCommits.has(d.commit)) otherCommits.add(d.commit);
    if (nonEmpty(d.servedVersion) && !obCommits.has(d.servedVersion)) otherCommits.add(d.servedVersion);
    if (nonEmpty(d.environment)) {
      const env = d.environment.trim().toUpperCase();
      if (!obEnvs.has(env)) otherEnvs.add(env);
    }
  }

  const obResultAt = obSucceededDeliveries.length > 0
    ? Math.max(...obSucceededDeliveries.map(d => d.occurredAt))
    : obDeliveries.length > 0
      ? Math.max(...obDeliveries.map(d => d.occurredAt))
      : requestAt;

  return {
    currentRev, requestAt, matchedSlots, otherBoundSlots, otherTargetObligationsCount,
    obDeliveries, obSucceededDeliveries, obFailedDeliveries, obCommits, obEnvs, otherCommits, otherEnvs, obResultAt,
  };
}

function mentionsCommit(text: string, commit: string): boolean {
  const lower = text.toLowerCase();
  const full = commit.trim().toLowerCase();
  return lower.includes(full) || (full.length >= 7 && lower.includes(full.slice(0, 7)));
}

function mentionsAnyCommit(text: string, commits: Set<string>): boolean {
  for (const c of commits) if (mentionsCommit(text, c)) return true;
  return false;
}

function mentionsEnv(text: string, envUpper: string): boolean {
  const escaped = envUpper.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i").test(text);
}

function mentionsAnyEnv(text: string, envs: Set<string>): boolean {
  for (const env of envs) if (mentionsEnv(text, env)) return true;
  return false;
}

function targetsOriginalRequester(fact: ChatFact, original: Address, index: FactIndex): boolean {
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

export function isSameObligationSentReceipt(receipt: ReceiptFact, original: Address, scope: ObligationScope): boolean {
  if (receipt.unavailable || receipt.state !== "sent" || receipt.rev !== scope.currentRev) return false;
  if (!sameAddress(receipt.target, original)) return false;
  if (scope.obResultAt !== null && receipt.occurredAt < scope.obResultAt) return false;
  if (scope.requestAt !== null && receipt.occurredAt <= scope.requestAt) return false;
  const slot = factSlotKey(receipt);
  if (scope.matchedSlots.has(slot)) return true;
  if (scope.otherBoundSlots.has(slot)) return false;
  return scope.otherTargetObligationsCount === 0;
}

export function hasAmbiguousSentReceipt(receipts: readonly ReceiptFact[], original: Address, scope: ObligationScope): boolean {
  if (scope.otherTargetObligationsCount === 0) return false;
  return receipts.some(r => {
    if (r.unavailable || r.state !== "sent" || r.rev !== scope.currentRev || !sameAddress(r.target, original)) return false;
    if (scope.obResultAt !== null && r.occurredAt < scope.obResultAt) return false;
    if (scope.requestAt !== null && r.occurredAt <= scope.requestAt) return false;
    const slot = factSlotKey(r);
    return !scope.matchedSlots.has(slot) && !scope.otherBoundSlots.has(slot);
  });
}

export function isValidOwnerNotification(
  fact: Fact,
  original: Address,
  index: FactIndex,
  scope: ObligationScope,
  allowFreeTextWhenNoDelivery = false,
): boolean {
  if (fact.kind !== "chat") return false;
  const slot = factSlotKey(fact);
  const latest = index.latestBySlot.get(slot);
  if (!latest || latest.unavailable || fact.unavailable) return false;
  if (fact.direction !== "outgoing" || (fact.origin !== "owner" && fact.origin !== "delegated")) return false;
  if (!targetsOriginalRequester(fact, original, index)) return false;
  if (scope.otherBoundSlots.has(slot) && !scope.matchedSlots.has(slot)) return false;

  if (scope.obResultAt !== null && fact.occurredAt < scope.obResultAt) return false;
  if (scope.requestAt !== null && fact.occurredAt <= scope.requestAt) return false;

  const text = fact.text.trim();
  if (!text) return false;
  const clauses = text.split(CLAUSE_SPLIT_RE).map(c => c.trim()).filter(Boolean);

  if (scope.obDeliveries.length > 0) {
    const citesObCommit = mentionsAnyCommit(text, scope.obCommits);
    if (mentionsAnyCommit(text, scope.otherCommits) && !citesObCommit) return false;
    if (OLD_VERSION_RE.test(text) && !citesObCommit) return false;

    // 若提及当前环境或当前提交的分句本身是否定/延后（如“DEV 还没部署”），不能算已通知。
    const negatesTarget = clauses.some(c =>
      CLAUSE_NOT_DONE_RE.test(c) && (mentionsAnyCommit(c, scope.obCommits) || mentionsAnyEnv(c, scope.obEnvs)));
    if (negatesTarget) return false;

    const doneClauses = clauses.filter(c =>
      !CLAUSE_NOT_DONE_RE.test(c)
      && !(mentionsAnyEnv(c, scope.otherEnvs) && !mentionsAnyEnv(c, scope.obEnvs)));
    const hasCommit = doneClauses.some(c => mentionsAnyCommit(c, scope.obCommits));
    const hasEnv = scope.obEnvs.size > 0 && doneClauses.some(c => mentionsAnyEnv(c, scope.obEnvs));
    const hasDone = doneClauses.some(c =>
      RESULT_DONE_RE.test(c) || (scope.obFailedDeliveries.length > 0 && FAIL_NOTIFY_RE.test(c)));
    return hasCommit || (hasEnv && hasDone);
  }

  if (!allowFreeTextWhenNoDelivery) return false;
  return clauses.some(c => !CLAUSE_NOT_DONE_RE.test(c) && RESULT_DONE_RE.test(c));
}

export function findValidOwnerNotifications(index: FactIndex, original: Address, scope: ObligationScope): ChatFact[] {
  const valid: ChatFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (fact.kind === "chat" && isValidOwnerNotification(fact, original, index, scope, false)) {
      valid.push(fact);
    }
  }
  return valid;
}

export function isValidWaiverFact(fact: Fact, original: Address, index: FactIndex, scope: ObligationScope): boolean {
  const slot = factSlotKey(fact);
  const latest = index.latestBySlot.get(slot);
  if (!latest || latest.unavailable || fact.unavailable) return false;
  if (fact.kind === "receipt") return isSameObligationSentReceipt(fact, original, scope);
  if (fact.kind === "draft" || fact.kind === "delivery" || fact.kind === "approval") return false;
  if (isValidOwnerNotification(fact, original, index, scope, true)) return true;

  if (fact.source !== original.source || fact.accountKey !== original.accountKey) return false;
  if (scope.otherBoundSlots.has(slot) && !scope.matchedSlots.has(slot)) return false;
  if (scope.requestAt !== null && fact.occurredAt <= scope.requestAt) return false;

  const isOwner = fact.origin === "owner";
  const isRequester = fact.origin === "other" && fact.direction === "incoming" && fact.actorKey === original.recipientKey;
  if (!isOwner && !isRequester) return false;

  const text = fact.text.trim();
  if (!text || WAIVER_BLOCK_RE.test(text)) return false;
  return WAIVER_EXPLICIT_RE.test(text);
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
