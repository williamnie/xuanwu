import type { RunnerDatabase } from "../../db/database.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";

/** 已有提醒也从原始分拣记录读取复核范围。 */
export function getInboxReviewTarget(db: RunnerDatabase, id: number) {
  const item = getAttentionInboxItem(db, id);
  if (item?.primary_intent !== "inbox_needs_review") return null;
  const chatId = Number(item.schema_item.inbox_chat_id);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;
  const eventIds = [...new Set(item.evidence_refs.map(ref => Number(/^external_event:([1-9]\d*)$/.exec(ref)?.[1]))
    .filter(Number.isSafeInteger))];
  return { chatId, eventIds };
}
