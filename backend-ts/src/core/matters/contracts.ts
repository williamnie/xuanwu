/**
 * B0 三路只读合同。时间为 Unix 毫秒，编号、修订和游标均是不透明字符串。
 * v 是传输版本，rev 是需求范围版本，seq 是事项内从 1 开始的到达顺序。
 * 除 Judgment 外均由程序提供或校验。原话只随本轮材料传输，不进全局事件表。
 */
export const MATTER_VERSION = 1 as const;
type Versioned = { readonly v: typeof MATTER_VERSION };
export type Source = { source: string; accountKey: string };
export type Stream = Source & { objectKey: string };
export type SourceOffset = Stream & {
  cursor: string | null;
  coveredThrough: number | null; // 连续覆盖到这里，未知为 null
  gap: string | null; // 缺页、断线等原因，不能据此推断没有回复
};
export type Origin = "owner" | "delegated" | "other" | "agent" | "ownerSession" | "program";
export type FactKey = Source & {
  kind: "chat" | "approval" | "delivery" | "draft" | "receipt";
  nativeId: string; // 内生事件用稳定业务键，不能用到达时间或正文代替
  revision: string;
};
export type Evidence = FactKey & { segmentId?: string };
type Observed = Versioned & FactKey & {
  actorKey: string;
  chatKey: string | null;
  origin: Origin;
  occurredAt: number;
  receivedAt: number;
  ref: string; // 回读原件的无凭据引用
  // 删除、失权等变化用新修订投递，I 复核关联引用时必须使依赖旧证据的决定过期。
  unavailable?: "deleted" | "revoked" | "missing";
};
export type Address = Source & { chatKey: string; recipientKey: string };
export type ChatFact = Observed & {
  kind: "chat";
  chatKey: string;
  direction: "incoming" | "outgoing";
  recipientKey: string | null;
  text: string;
  segments?: readonly { id: string; text: string }[];
  replyTo?: Evidence;
};
export type DeliveryTarget = { environment: string; project?: string; commit?: string; attemptRef?: string };
export type ReplyBinding = {
  obligationId: string;
  request: Evidence;
  purpose: "notify";
  rev: number;
  delivery: Evidence;
  attemptRef: string;
};
/** clarify：写明了环境、还没交付，只问清版本或项目。发出去也只算回应过。 */
export type AnswerBinding = { obligationId: string; request: Evidence; purpose: "answer" | "respond" | "clarify"; rev: number };
export type DeliveryFact = Observed & {
  /** 非部署验收没有线上版本。凭已核对的交付候选或任务回执，不伪造 servedVersion。 */
  mode?: "local" | "commit" | "push" | "result";
  resultVersion?: string;
  cwd?: string;
  project?: string;
  kind: "delivery";
  rev: number;
  attemptRef: string;
  environment: string;
  commit: string;
  servedVersion: string | null;
  state: "pending" | "succeeded" | "failed" | "unknown";
};
export type Fact = ChatFact | DeliveryFact
  | (Observed & { kind: "approval"; grantRef: string; purpose: string })
  | (Observed & { kind: "draft"; rev: number; target: Address; state: "failed" | "rejected" | "prepared" })
  | (Observed & { kind: "receipt"; rev: number; bindings?: readonly (ReplyBinding | AnswerBinding)[]; actionRef: string; target: Address; state: "sent" | "failed" | "unknown" });

// H。身份、方向和可见性来自渠道记录，不能从消息文字或同名联系人推断。
export type SourceMessage = Omit<ChatFact, "v" | "source" | "accountKey" | "kind" | "nativeId"> & {
  nativeId: string | null;
  visibility: "allowed" | "excluded" | "muted" | "context";
};
export type SourceBatch = Versioned & Stream & {
  messages: readonly SourceMessage[];
  next: SourceOffset;
};
type Invalid = { status: "invalid"; reason: string };
/**
 * 只输出 allowed。按 occurredAt、来源五元组（按 FactKey 字段顺序、UTF-16 序）稳定排序。
 * 同键只取首份，身份冲突整批 invalid。无稳定 ID 留缺口待核实，不产生可执行事实。
 * offset=null 表示首次读取。异源、坏版本或坏批次 invalid，不推进游标。
 */
export type NormalizeChat = (sourceBatch: SourceBatch, offset: SourceOffset | null) =>
  | { status: "ok"; facts: readonly ChatFact[]; next: SourceOffset }
  | Invalid;

export type Intent = {
  rev: number;
  operation: "suggest" | "adopt" | "withdraw" | "pause" | "resume";
  proposerKey: string;
  basis: Evidence;
  before: string | null;
  after: string | null;
};
export type Obligation = {
  target?: DeliveryTarget;
  id: string;
  request: Evidence;
  beneficiary: Address;
  deliverableKey: string;
  deliverable: string;
  responsibleKey: string;
  dueAt: number | null;
  dueWords?: string;
  progress: "pending" | "responded" | "delivered" | "notified" | "waived" | "fulfilled" | "takenOver";
  conclusion?: string;
  evidence: readonly Evidence[];
};
export type Watermark = Source & { chatKey: string; version: string };
export type Basis = Versioned & {
  matterId: string;
  rev: number;
  lastSeq: number;
  decidedSeq: number; // 连续处理到此，不跳过空洞
  watermarks: readonly Watermark[];
};
export type MatterSnapshot = Basis & {
  state: "open" | "paused" | "closed" | "cancelled";
  goal: string;
  intents: readonly Intent[];
  obligations: readonly Obligation[];
  events: readonly { seq: number; evidence: Evidence; status: "pending" | "processed" | "superseded" }[];
};
export type NextStep = { kind: "review" | "ask" | "wait" | "work" | "reply" | "close"; reason: string; checkAt?: number };
/** 唯一接收模型建议的结构。只引用已有材料，禁止接收批准人、回执或核验结论。 */
export type Judgment = {
  choice: "attach" | "create" | "relate" | "ignore" | "clarify";
  candidates: readonly string[];
  evidence: readonly Evidence[];
  reason: string;
  changes: readonly {
    obligationId?: string; // 新增时由程序分配
    request: Evidence;
    purpose: string;
    proposal: "promise" | "respond" | "deliver" | "notify" | "waive" | "defer";
    evidence: readonly Evidence[]; // 提议交付、通知不代表已核实
  }[];
  next: NextStep;
  operations: readonly string[];
};
export type Decision = {
  basis: Basis;
  judgment: Judgment;
  obligations: readonly Obligation[];
  pendingSeqs: readonly number[];
  missing: readonly string[];
  canClose: boolean;
};
// C。纯函数。事件、待处理序号升序，责任按 id 排序。缺证据留未决，非法引用不产生决定。
export type ReduceMatter = (snapshot: MatterSnapshot, facts: readonly Fact[], judgment: Judgment) =>
  | { status: "ok"; decision: Decision }
  | Invalid;

// A。原请求地址由程序回读，候选正文由主脑拟好，缺少时不能伪造发送事实。
export type Conversation = {
  request: Evidence;
  original: Address;
  current: Address | null;
  watermarks: readonly Watermark[];
  facts: readonly Fact[]; // 含跨会话本人发言与发送回执
  draft?: { bindings?: readonly (ReplyBinding | AnswerBinding)[]; text: string; target: Address; basis: Basis };
  gap: string | null;
};
export type ReplyPlan =
  | { status: "draft"; bindings?: readonly (ReplyBinding | AnswerBinding)[]; target: Address; text: string; basis: Basis; request: Evidence }
  | { status: "stale" | "clarify" | "skip" | "reconcile"; reason: string };
// 版本或水位变化 stale，身份或依据不足 clarify，确实无需回复 skip，结果不明先 reconcile。
export type PlanReply = (snapshot: MatterSnapshot, decision: Decision, conversation: Conversation) => ReplyPlan;

export type Expected = Basis & { seenSeqs: readonly number[] };
export type Proposed = {
  decision: Decision;
  reply?: ReplyPlan;
  actions: readonly {
    businessKey: string; // 程序按事项、授权版本、目的、目标和命令序号生成，重试不变
    purpose: string;
    targetRef: string;
    grantRef?: string;
    authorizationVersion: string | null;
    commandSeq: number;
  }[];
};
export type CommitResult =
  | { status: "applied" | "duplicate"; decisionRef: string; actionRefs: readonly string[] }
  | { status: "stale" | "denied"; reason: string };
/**
 * I。事务内核对版本、范围、会话水位与实际已读集合。重复返回原引用（动作按命令序号），
 * 过期重判，非法引用、坏版本或无权限拒绝。存储故障抛错并回滚，外部调用只在提交后执行。
 */
export type CommitDecision = (expected: Expected, proposed: Proposed) => CommitResult;

export interface MatterContracts {
  normalizeChat: NormalizeChat;
  reduceMatter: ReduceMatter;
  planReply: PlanReply;
  commitDecision: CommitDecision;
}
