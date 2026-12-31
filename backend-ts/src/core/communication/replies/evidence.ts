import {
  MATTER_VERSION,
  type Address,
  type Basis,
  type ChatFact,
  type DeliveryFact,
  type Evidence,
  type Fact,
  type FactKey,
  type Intent,
  type Watermark,
} from "../../matters/contracts.ts";

export type ReceiptFact = Extract<Fact, { kind: "receipt" }>;

const ACK_ONLY_RE = /(收到|好的|好滴|好嘞|知道了|明白|了解|我看看|我看下|稍等|晚点|待会|一会|回头|马上|稍后|正在看|正在弄|先看下|晚些|明天给你|回头给你|got it|noted|will check|later)/i;
const RESULT_NOTIFY_RE = /(已部署|部署好了|部署完成|部署完毕|已上线|上线了|已发布|发好了|发上去了|发到|已更新|更新好了|更新完了|已发|已处理|处理好了|已完成|完成了|办妥|搞定了|修好了|已修复|已经发|已经上|已经更|已经部署|deployed|released|shipped|updated|fixed)/i;
const FAIL_NOTIFY_RE = /(部署失败|发布失败|构建失败|上线失败|deploy failed|release failed)/i;
const FUTURE_DEFER_RE = /(晚点发|稍后发|一会儿发|一会发|回头发|回头给你|晚点给你|稍后给你|明天给你|正在部署|准备部署|快好了|还没发|尚未部署|还未部署|还没部署|还没上线|未部署|未上线|暂未部署|先不发|先别发)/i;
const OLD_VERSION_RE = /(旧版|上一版|上次那个|前一个版本|old version|previous version)/i;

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

function mentionsCommit(text: string, commit: string | null | undefined): boolean {
  if (!nonEmpty(commit)) return false;
  const lower = text.toLowerCase();
  const full = commit.trim().toLowerCase();
  return lower.includes(full) || (full.length >= 7 && lower.includes(full.slice(0, 7)));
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

function deliverySummary(index: FactIndex, currentRev: number) {
  const deliveries: DeliveryFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (fact.kind === "delivery" && !fact.unavailable) deliveries.push(fact);
  }
  const currentSucceeded = deliveries.filter(d => d.rev === currentRev && d.state === "succeeded");
  const currentFailed = deliveries.filter(d => d.rev === currentRev && d.state === "failed");
  const currentCommits = new Set<string>();
  for (const d of currentSucceeded) {
    if (nonEmpty(d.commit)) currentCommits.add(d.commit);
    if (nonEmpty(d.servedVersion)) currentCommits.add(d.servedVersion);
  }
  const olderCommits = new Set<string>();
  for (const d of deliveries) {
    if (d.rev >= currentRev) continue;
    if (nonEmpty(d.commit) && !currentCommits.has(d.commit)) olderCommits.add(d.commit);
    if (nonEmpty(d.servedVersion) && !currentCommits.has(d.servedVersion)) olderCommits.add(d.servedVersion);
  }
  const latestSucceededAt = currentSucceeded.length ? Math.max(...currentSucceeded.map(d => d.occurredAt)) : null;
  const anyDeliveryAt = deliveries.length ? Math.max(...deliveries.map(d => d.occurredAt)) : null;
  return { currentSucceeded, currentFailed, currentCommits, olderCommits, latestSucceededAt, anyDeliveryAt };
}

export function isValidOwnerNotification(
  fact: Fact,
  original: Address,
  index: FactIndex,
  currentRev: number,
  requestAt: number | null,
): boolean {
  if (fact.kind !== "chat") return false;
  const latest = index.latestBySlot.get(factSlotKey(fact));
  if (!latest || latest.unavailable || fact.unavailable) return false;
  if (fact.direction !== "outgoing") return false;
  if (fact.origin !== "owner" && fact.origin !== "delegated") return false;
  if (!targetsOriginalRequester(fact, original, index)) return false;

  const { currentFailed, currentCommits, olderCommits, latestSucceededAt, anyDeliveryAt } = deliverySummary(index, currentRev);
  const floorAt = latestSucceededAt ?? anyDeliveryAt ?? requestAt ?? 0;
  if (fact.occurredAt < floorAt) return false;
  if (latestSucceededAt === null && requestAt !== null && fact.occurredAt <= requestAt) return false;

  const text = fact.text.trim();
  if (!text) return false;

  const mentionsCurrentCommit = Array.from(currentCommits).some(c => mentionsCommit(text, c));
  const mentionsOlderCommit = Array.from(olderCommits).some(c => mentionsCommit(text, c));
  if (mentionsOlderCommit && !mentionsCurrentCommit) return false;
  if (OLD_VERSION_RE.test(text) && !mentionsCurrentCommit) return false;

  const isFutureDefer = FUTURE_DEFER_RE.test(text);
  if (isFutureDefer) return false;
  if (mentionsCurrentCommit) return true;
  if (RESULT_NOTIFY_RE.test(text)) return true;
  if (currentFailed.length > 0 && FAIL_NOTIFY_RE.test(text)) return true;
  if (ACK_ONLY_RE.test(text)) return false;
  return false;
}

export function findValidOwnerNotifications(
  index: FactIndex,
  original: Address,
  currentRev: number,
  requestAt: number | null,
): ChatFact[] {
  const valid: ChatFact[] = [];
  for (const fact of index.latestBySlot.values()) {
    if (fact.kind === "chat" && isValidOwnerNotification(fact, original, index, currentRev, requestAt)) {
      valid.push(fact);
    }
  }
  return valid;
}

export function isValidWaiverFact(
  fact: Fact,
  original: Address,
  index: FactIndex,
  currentRev: number,
  requestAt: number | null,
): boolean {
  const latest = index.latestBySlot.get(factSlotKey(fact));
  if (!latest || latest.unavailable || fact.unavailable) return false;
  if (fact.kind === "receipt") {
    return fact.rev === currentRev && sameAddress(fact.target, original) && fact.state === "sent";
  }
  if (fact.kind === "draft" || fact.kind === "delivery" || fact.kind === "approval") return false;
  if (isValidOwnerNotification(fact, original, index, currentRev, requestAt)) return true;

  if (fact.source !== original.source || fact.accountKey !== original.accountKey) return false;
  if (requestAt !== null && fact.occurredAt <= requestAt) return false;

  const text = fact.text.trim();
  if (!text) return false;

  if (fact.origin === "owner") {
    if (ACK_ONLY_RE.test(text) && !/(不用回|无需回|不必回|别回|取消|作废|当面|已告知|已通知)/.test(text)) return false;
    return true;
  }
  if (fact.origin === "other" && fact.direction === "incoming" && fact.actorKey === original.recipientKey) {
    return true;
  }
  return false;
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
    if (basisFact && basisFact.unavailable) return false;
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
