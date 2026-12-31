import {
  MATTER_VERSION, type ChatFact, type FactKey, type NormalizeChat, type Origin, type SourceBatch, type SourceMessage, type SourceOffset,
  type Stream,
} from "../../matters/contracts.ts";

const VISIBILITY: Record<SourceMessage["visibility"], true> = { allowed: true, excluded: true, muted: true, context: true };
const KIND: Record<FactKey["kind"], true> = { chat: true, approval: true, delivery: true, draft: true, receipt: true };
const UNAVAILABLE: Record<NonNullable<SourceMessage["unavailable"]>, true> = { deleted: true, revoked: true, missing: true };
/** 聊天里谁的话只能朝哪边走。对不上说明渠道记错了人，不能拿来认主人的承诺。 */
const DIRECTION: Record<Origin, ChatFact["direction"] | null> = {
  owner: "outgoing", delegated: "outgoing", other: "incoming", agent: null, ownerSession: null, program: null,
};
const NO_ID = "有消息没有稳定编号，待核实";
const NO_COVERAGE = "来源没有确认连续覆盖到哪里";

// 批次来自插件，类型只在编译时管用，用到的字段都在这里实际核对一遍。
const isObject = (value: unknown): boolean => typeof value === "object" && value !== null;
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";
const isTime = (value: unknown) => Number.isSafeInteger(value);
const present = (...values: unknown[]) => values.every(value => typeof value === "string" && value.trim() !== "");
const known = (names: object, value: unknown) => typeof value === "string" && Object.hasOwn(names, value);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // 就是 UTF-16 序，不受语言设置影响
const sameStream = (a: Stream, b: Stream) => a.source === b.source && a.accountKey === b.accountKey && a.objectKey === b.objectKey;
/** 与主库核对身份用的字段一致。 */
const sameIdentity = (a: SourceMessage, b: SourceMessage) => a.actorKey === b.actorKey && a.chatKey === b.chatKey && a.origin === b.origin
  && a.direction === b.direction && a.recipientKey === b.recipientKey && a.ref === b.ref;

function badOffset(offset: SourceOffset, batch: SourceBatch): string | undefined {
  if (!isObject(offset)) return "缺少来源进度";
  if (!sameStream(batch, offset)) return "进度不属于这个来源";
  if (!isTextOrNull(offset.cursor) || !isTextOrNull(offset.gap)) return "游标或缺口说明不是文字";
  if (offset.coveredThrough !== null && !isTime(offset.coveredThrough)) return "覆盖时间不对";
}

function badBatch(batch: SourceBatch, offset: SourceOffset | null): string | undefined {
  if (!isObject(batch) || batch.v !== MATTER_VERSION) return "不认识这版消息批次";
  if (!present(batch.source, batch.accountKey, batch.objectKey)) return "批次缺少来源、账号或对象";
  if (!Array.isArray(batch.messages)) return "批次没有消息列表";
  return badOffset(batch.next, batch) ?? (offset === null ? undefined : badOffset(offset, batch));
}

function badMessage(m: SourceMessage): string | undefined {
  if (!present(m.actorKey, m.chatKey, m.ref) || (m.recipientKey !== null && !present(m.recipientKey))) return "消息缺少人物、聊天或原件引用";
  if (typeof m.text !== "string") return "消息没有正文";
  if (!isTime(m.occurredAt) || !isTime(m.receivedAt)) return "消息时间不对";
  if (!known(DIRECTION, m.origin)) return "不认识消息的来源身份";
  if (DIRECTION[m.origin] ? m.direction !== DIRECTION[m.origin] : m.direction !== "incoming" && m.direction !== "outgoing") return "消息的来源身份与方向对不上";
  if (m.unavailable !== undefined && !known(UNAVAILABLE, m.unavailable)) return "不认识消息的失效原因";
  if (m.segments !== undefined) {
    // 先展开，every 会跳过数组空位，展开后空位是 undefined，逐项都查得到。
    if (!Array.isArray(m.segments) || ![...m.segments].every(part => isObject(part) && present(part.id) && typeof part.text === "string")) return "分句缺少编号或正文";
    if (new Set(m.segments.map(part => part.id)).size !== m.segments.length) return "分句编号重复";
  }
  const quoted = m.replyTo;
  if (quoted !== undefined && (!isObject(quoted) || !known(KIND, quoted.kind) || !present(quoted.source, quoted.accountKey, quoted.nativeId, quoted.revision)
    || (quoted.segmentId !== undefined && !present(quoted.segmentId)))) return "引用的消息缺少稳定编号";
}

/** 有缺口就停在上次确认的位置，下次从那里重读，重叠的靠稳定编号去重。 */
function advance(offset: SourceOffset | null, next: SourceOffset, missingId: boolean): SourceOffset {
  const { source, accountKey, objectKey, cursor, coveredThrough } = next;
  const held = { source, accountKey, objectKey, cursor: offset?.cursor ?? null, coveredThrough: offset?.coveredThrough ?? null };
  const gaps = [next.gap, missingId ? NO_ID : null].filter(gap => gap !== null);
  if (gaps.length) return { ...held, gap: gaps.join("；") };
  if (offset) {
    const before = offset.coveredThrough;
    if (before !== null && coveredThrough === null) return { ...held, gap: offset.gap ?? NO_COVERAGE };
    if (before !== null && coveredThrough! < before) return { ...held, gap: offset.gap };
    // 游标看不出先后。只有连续覆盖确实往前走了，才证明缺口补上，否则可能只是旧页重放。
    if (offset.gap !== null && coveredThrough === before) return { ...held, gap: offset.gap };
  }
  return { source, accountKey, objectKey, cursor, coveredThrough, gap: null };
}

/**
 * 只整理这一批，不看有没有旧待办，也不按时间远近筛。主人先开口、离线多日后补采都照常输出。
 * 跨批去重由主库按同一组键完成。批次里看不出从哪个游标读起，下面两点要靠渠道接线保证：
 * 缺口还没补齐时，实时消息也要在 next.gap 里写明；补齐后要给出更靠后的 coveredThrough，否则缺口一直留着。
 */
export const normalizeChat: NormalizeChat = (sourceBatch, offset) => {
  const invalid = (reason: string) => ({ status: "invalid" as const, reason });
  const bad = badBatch(sourceBatch, offset);
  if (bad) return invalid(bad);

  const { source, accountKey, messages, next } = sourceBatch;
  type Copies = { nativeId: string; first: SourceMessage; same: boolean; seen: boolean; hidden: boolean; bad?: string };
  const groups = new Map<string, Copies>();
  let missingId = false;
  for (const message of messages) {
    if (!isObject(message) || !known(VISIBILITY, message.visibility)) return invalid("不认识消息的可见范围");
    const allowed = message.visibility === "allowed", nativeId = message.nativeId ?? "";
    if (typeof nativeId === "string" && !nativeId.trim()) {
      missingId ||= allowed; // 不输出的也不必核实
      continue;
    }
    if (!present(nativeId, message.revision)) {
      if (allowed) return invalid("消息的编号或修订不对");
      continue;
    }
    const key = JSON.stringify([nativeId, message.revision]); // 来源、账号和类型整批相同
    const group = groups.get(key) ?? { nativeId, first: message, same: true, seen: false, hidden: false };
    groups.set(key, group);
    group.same &&= sameIdentity(group.first, message);
    group.seen ||= allowed;
    group.hidden ||= !allowed;
    if (allowed) group.bad ??= badMessage(message);
  }

  const facts: ChatFact[] = [];
  for (const { nativeId, first, same, seen, hidden, bad } of groups.values()) {
    if (!seen) continue; // 整条都不该看，坏了也不连累别的聊天
    if (!same) return invalid("同一条消息的身份或原件引用不一致");
    if (hidden) continue; // 有一份不让看就不看
    if (bad) return invalid(bad);
    const { visibility, ...message } = first;
    facts.push({ ...message, v: MATTER_VERSION, source, accountKey, kind: "chat", nativeId });
  }
  facts.sort((a, b) => a.occurredAt - b.occurredAt || byText(a.nativeId, b.nativeId) || byText(a.revision, b.revision));
  return { status: "ok", facts, next: advance(offset, next, missingId) };
};
