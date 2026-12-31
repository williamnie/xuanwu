import {
  MATTER_VERSION, type ChatFact, type NormalizeChat, type Origin, type SourceBatch, type SourceMessage, type SourceOffset, type Stream,
} from "../../matters/contracts.ts";

const VISIBILITY: Record<SourceMessage["visibility"], true> = { allowed: true, excluded: true, muted: true, context: true };
/** 聊天里谁的话只能朝哪边走。对不上说明渠道记错了人，不能拿来认主人的承诺。 */
const DIRECTION: Record<Origin, ChatFact["direction"] | null> = {
  owner: "outgoing", delegated: "outgoing", other: "incoming", agent: null, ownerSession: null, program: null,
};
const NO_ID = "有消息没有稳定编号，待核实";
const NO_COVERAGE = "来源没有确认连续覆盖到哪里";

const present = (...values: unknown[]) => values.every(value => typeof value === "string" && value.trim() !== "");
const isTime = (value: unknown) => Number.isSafeInteger(value);
const sameStream = (a: Stream, b: Stream) => a.source === b.source && a.accountKey === b.accountKey && a.objectKey === b.objectKey;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // 就是 UTF-16 序，不受语言设置影响
/** 与主库核对身份用的字段一致。 */
const identity = (m: SourceMessage) => JSON.stringify([m.actorKey, m.chatKey, m.origin, m.direction, m.recipientKey, m.ref]);

function badBatch(batch: SourceBatch, offset: SourceOffset | null): string | undefined {
  if (batch.v !== MATTER_VERSION) return "不认识这版消息批次";
  if (!present(batch.source, batch.accountKey, batch.objectKey)) return "批次缺少来源、账号或对象";
  if (!sameStream(batch, batch.next)) return "下一游标不属于这个来源";
  if (offset && !sameStream(batch, offset)) return "已存进度不属于这个来源";
  if (batch.next.coveredThrough !== null && !isTime(batch.next.coveredThrough)) return "覆盖时间不对";
}

function badMessage(m: SourceMessage): string | undefined {
  if (!present(m.revision, m.actorKey, m.chatKey, m.ref) || (m.recipientKey !== null && !present(m.recipientKey))) return "消息缺少修订、人物、聊天或原件引用";
  if (!isTime(m.occurredAt) || !isTime(m.receivedAt)) return "消息时间不对";
  if (!Object.hasOwn(DIRECTION, m.origin)) return "不认识消息的来源身份";
  if (DIRECTION[m.origin] ? m.direction !== DIRECTION[m.origin] : m.direction !== "incoming" && m.direction !== "outgoing") return "消息的来源身份与方向对不上";
  const segments = m.segments?.map(part => part.id) ?? [];
  if (!present(...segments) || new Set(segments).size !== segments.length) return "分句编号缺失或重复";
  if (m.replyTo && !present(m.replyTo.source, m.replyTo.accountKey, m.replyTo.kind, m.replyTo.nativeId, m.replyTo.revision)) return "引用的消息缺少稳定编号";
}

/** 有缺口就停在上次确认的位置，下次从那里重读，重叠的靠稳定编号去重。 */
function advance(offset: SourceOffset | null, next: SourceOffset, missingId: boolean): SourceOffset {
  const { source, accountKey, objectKey, cursor, coveredThrough } = next;
  const held = { source, accountKey, objectKey, cursor: offset?.cursor ?? null, coveredThrough: offset?.coveredThrough ?? null };
  const gaps = [next.gap, missingId ? NO_ID : null].filter(gap => gap !== null);
  if (gaps.length) return { ...held, gap: gaps.join("；") };
  if (offset && offset.coveredThrough !== null) {
    if (coveredThrough === null) return { ...held, gap: offset.gap ?? NO_COVERAGE };
    if (coveredThrough < offset.coveredThrough) return { ...held, gap: offset.gap };
  }
  // 没有往前走的重送，证明不了之前的缺口已经补上。
  if (offset && cursor === offset.cursor && coveredThrough === offset.coveredThrough) return { ...held, gap: offset.gap };
  return { source, accountKey, objectKey, cursor, coveredThrough, gap: null };
}

/**
 * 只整理这一批，不看有没有旧待办，也不按时间远近筛。主人先开口、离线多日后补采都照常输出。
 * 跨批去重由主库按同一组键完成。批次里看不出从哪个游标读起，所以缺口还没补齐时，
 * 渠道送来的实时消息也要在 next.gap 里写明，不能写 null。
 */
export const normalizeChat: NormalizeChat = (sourceBatch, offset) => {
  const invalid = (reason: string) => ({ status: "invalid" as const, reason });
  const bad = badBatch(sourceBatch, offset);
  if (bad) return invalid(bad);

  const { source, accountKey, messages, next } = sourceBatch;
  const copies = new Map<string, { nativeId: string; first: SourceMessage; same: boolean; seen: boolean; hidden: boolean }>();
  let missingId = false;
  for (const message of messages) {
    if (!Object.hasOwn(VISIBILITY, message.visibility)) return invalid("不认识消息的可见范围");
    const allowed = message.visibility === "allowed", { nativeId } = message;
    if (nativeId === null || !present(nativeId)) {
      missingId ||= allowed;
      continue;
    }
    const key = JSON.stringify([nativeId, message.revision]); // 来源、账号和类型整批相同
    const known = copies.get(key);
    if (!known) copies.set(key, { nativeId, first: message, same: true, seen: allowed, hidden: !allowed });
    else {
      known.same &&= identity(known.first) === identity(message);
      known.seen ||= allowed;
      known.hidden ||= !allowed;
    }
  }

  const facts: ChatFact[] = [];
  for (const { nativeId, first, same, seen, hidden } of copies.values()) {
    if (!seen) continue; // 整条都不该看，坏了也不连累别的聊天
    if (!same) return invalid("同一条消息的身份或原件引用不一致");
    if (hidden) continue; // 有一份不让看就不看
    const reason = badMessage(first);
    if (reason) return invalid(reason);
    const { visibility, ...message } = first;
    facts.push({ ...message, v: MATTER_VERSION, source, accountKey, kind: "chat", nativeId });
  }
  facts.sort((a, b) => a.occurredAt - b.occurredAt || byText(a.nativeId, b.nativeId) || byText(a.revision, b.revision));
  return { status: "ok", facts, next: advance(offset, next, missingId) };
};
