import { mengHao, mengHaoAt } from "../../exam/mengHao.ts";
import {
  MATTER_VERSION,
  type Address,
  type Basis,
  type ChatFact,
  type Conversation,
  type Decision,
  type Evidence,
  type Fact,
  type MatterSnapshot,
  type Obligation,
} from "../../matters/contracts.ts";

export const sample = mengHao();
const [rawReq, , rawAck, rawApproval, rawDelivery, rawFailedDraft, rawOwnerNotify, rawThanks] = sample.facts;
if (rawReq.kind !== "chat" || rawAck.kind !== "chat" || rawApproval.kind !== "approval"
  || rawDelivery.kind !== "delivery" || rawFailedDraft.kind !== "draft"
  || rawOwnerNotify.kind !== "chat" || rawThanks.kind !== "chat") {
  throw new Error("孟浩基线夹具顺序不符合预期");
}
export const reqFact = rawReq;
export const ackFact = rawAck;
export const approvalFact = rawApproval;
export const deliveryFact = rawDelivery;
export const failedDraftFact = rawFailedDraft;
export const ownerNotifyFact = rawOwnerNotify;
export const thanksFact = rawThanks;
export const v = MATTER_VERSION;
export const channel = { source: "fake-dws", accountKey: "owner-1" };
export const originalTarget: Address = { ...channel, chatKey: "C1", recipientKey: "P1" };

export function evidenceOf(fact: Fact, segmentId?: string): Evidence {
  const base: Evidence = {
    source: fact.source,
    accountKey: fact.accountKey,
    kind: fact.kind,
    nativeId: fact.nativeId,
    revision: fact.revision,
  };
  return segmentId === undefined ? base : { ...base, segmentId };
}

export function basisOf(snapshot: MatterSnapshot, overrides: Partial<Basis> = {}): Basis {
  return {
    v: snapshot.v,
    matterId: snapshot.matterId,
    rev: snapshot.rev,
    lastSeq: snapshot.lastSeq,
    decidedSeq: snapshot.lastSeq,
    watermarks: snapshot.watermarks.map(w => ({ ...w })),
    ...overrides,
  };
}

export function makeObligation(request: Evidence, overrides: Partial<Obligation> = {}): Obligation {
  return {
    id: "ob-1",
    request,
    beneficiary: { ...originalTarget },
    deliverableKey: "deploy:DEV:A",
    deliverable: "把 A 分支部署到 DEV",
    responsibleKey: "owner-1",
    dueAt: null,
    progress: "delivered",
    evidence: [evidenceOf(deliveryFact)],
    ...overrides,
  };
}

export function makeDecision(
  snapshot: MatterSnapshot,
  request: Evidence,
  overrides: {
    basis?: Partial<Basis>;
    obligation?: Partial<Obligation> | null;
    obligations?: readonly Obligation[];
    nextKind?: Decision["judgment"]["next"]["kind"];
    nextReason?: string;
    choice?: Decision["judgment"]["choice"];
    changes?: Decision["judgment"]["changes"];
    evidence?: readonly Evidence[];
    pendingSeqs?: readonly number[];
    missing?: readonly string[];
    canClose?: boolean;
  } = {},
): Decision {
  const basis = basisOf(snapshot, overrides.basis);
  const obligations = overrides.obligations
    ?? (overrides.obligation === null ? [] : [makeObligation(request, overrides.obligation)]);
  return {
    basis,
    judgment: {
      choice: overrides.choice ?? "attach",
      candidates: [snapshot.matterId],
      evidence: overrides.evidence ?? [request, evidenceOf(deliveryFact)],
      reason: "DEV 已核实，需要向原请求人汇报部署结果",
      changes: overrides.changes ?? [],
      next: {
        kind: overrides.nextKind ?? "reply",
        reason: overrides.nextReason ?? "拟定回复给原请求人确认",
      },
      operations: [],
    },
    obligations,
    pendingSeqs: overrides.pendingSeqs ?? [],
    missing: overrides.missing ?? ["待通知原请求人"],
    canClose: overrides.canClose ?? false,
  };
}

export function buildBaseline(through = failedDraftFact.receivedAt) {
  const state = mengHaoAt(sample, through);
  const decision = makeDecision(state.snapshot, state.conversation.request);
  const conversation: Conversation = {
    ...state.conversation,
    draft: {
      text: `A 分支已部署到 DEV（版本 ${sample.m.slice(0, 7)}），麻烦看下。`,
      target: { ...originalTarget },
      basis: basisOf(state.snapshot),
    },
  };
  return { snapshot: state.snapshot, decision, conversation };
}

export function makeChat(overrides: Partial<ChatFact> & { nativeId: string; text: string }): ChatFact {
  return {
    v,
    ...channel,
    kind: "chat",
    revision: "1",
    chatKey: "C2",
    actorKey: "owner-1",
    recipientKey: "P1",
    direction: "outgoing",
    origin: "owner",
    occurredAt: deliveryFact.occurredAt + 60_000,
    receivedAt: deliveryFact.occurredAt + 60_000,
    ref: "fake-dws:" + overrides.nativeId,
    ...overrides,
  };
}
