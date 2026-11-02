/**
 * TD-6 3.2「待决汇总」：有新的待用户决定的事项后防抖 30 秒（最新一件出现满 30 秒才发），
 * 发一条带短号的编号列表 + 指令提示。只列还没给过短号的事项；给过短号即视为提过。
 * 值守时由 sendContactMessage 攒着（短号照样分配，早报与上班补发用同一组编号）。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { assignContactRef, findValidContactRef, type ContactRef } from "./contactRefs.ts";
import { sendContactMessage, type ContactMessageResult } from "./contactDelivery.ts";
import { contactRoute, readContactSettings } from "./contactSettings.ts";
import { listPendingDecisions, type PendingDecision } from "./pendingDecisions.ts";

export const PENDING_DIGEST_DEBOUNCE_MS = 30_000;
export const PENDING_DIGEST_MAX_ITEMS = 10;
export const COMMAND_HINT = "回复「批准 编号」「驳回 编号」，或「批准 编号 以后自动」。";

export type PendingDigestResult = {
  status: "skipped" | "debounced" | ContactMessageResult["status"];
  items: number;
};

export function runPendingDigestOnce(db: RunnerDatabase, options: { now?: Date } = {}): PendingDigestResult {
  const now = options.now ?? new Date();
  const settings = readContactSettings(db);
  if (!contactRoute(settings) || !settings.notify_pending) return { status: "skipped", items: 0 };
  const fresh = listPendingDecisions(db).filter((item) => !findValidContactRef(db, item.ref, now));
  if (fresh.length === 0) return { status: "skipped", items: 0 };
  const newest = Math.max(...fresh.map((item) => Date.parse(item.created_at)).filter(Number.isFinite));
  if (Number.isFinite(newest) && now.getTime() - newest < PENDING_DIGEST_DEBOUNCE_MS) return { status: "debounced", items: fresh.length };
  const numbered = fresh.map((item) => ({ item, ref: assignContactRef(db, item.ref, now) }));
  const key = createHash("sha256").update(numbered.map(({ item }) => item.ref).sort().join("\n")).digest("hex").slice(0, 24);
  const result = sendContactMessage(db, {
    kind: "pending_digest",
    text: formatPendingDigest(numbered),
    idempotencyKey: `pending_digest:${key}`,
    summary: `有 ${numbered.length} 件事等你决定`,
    payload: { refs: numbered.map(({ ref }) => ({ short_no: ref.short_no, action_id: ref.action_id })) },
    now
  });
  return { status: result.status, items: numbered.length };
}

export function formatPendingDigest(items: Array<{ item: PendingDecision; ref: ContactRef }>): string {
  const lines = items.slice(0, PENDING_DIGEST_MAX_ITEMS).map(({ item, ref }) => `#${ref.short_no} ${item.summary}`);
  if (items.length > PENDING_DIGEST_MAX_ITEMS) lines.push(`……还有 ${items.length - PENDING_DIGEST_MAX_ITEMS} 件，去网页 Attention 看`);
  return [`有 ${items.length} 件事等你决定：`, "", ...lines.flatMap((line) => [line, ""]), COMMAND_HINT].join("\n");
}
