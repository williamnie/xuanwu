import { appIsOnline } from "../../app/appPresence.ts";
/**
 * TD-6 3.2「待决汇总」：有新的待用户决定的事项后防抖 30 秒（最新一件出现满 30 秒才发），
 * 发一条带短号的编号列表 + 指令提示。与卡片共用事项、目标级发送责任；短号不代表已告知。
 * 值守时由 sendContactMessage 攒着（短号照样分配，早报与上班补发用同一组编号）。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { assignContactRef, type ContactRef } from "./contactRefs.ts";
import { sendContactMessage, type ContactMessageResult } from "./contactDelivery.ts";
import { contactRoute, readContactSettings } from "./contactSettings.ts";
import { listPendingDecisions, type PendingDecision } from "./pendingDecisions.ts";
import { claimedNotificationSubjects, failedNotificationGeneration } from "../../notifications/notificationSubjects.ts";

export const PENDING_DIGEST_DEBOUNCE_MS = 30_000;
export const PENDING_DIGEST_MAX_ITEMS = 10;
export const COMMAND_HINT = "回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。";

export type PendingDigestResult = {
  status: "skipped" | "debounced" | ContactMessageResult["status"];
  items: number;
};

export function runPendingDigestOnce(db: RunnerDatabase, options: { now?: Date } = {}): PendingDigestResult {
  return db.transaction(() => runPendingDigestLocked(db, options)).immediate();
}

function runPendingDigestLocked(db: RunnerDatabase, options: { now?: Date }): PendingDigestResult {
  const now = options.now ?? new Date();
  if (appIsOnline(db, now.getTime())) return { status: "skipped", items: 0 };
  const settings = readContactSettings(db);
  const route = contactRoute(settings);
  if (!route || !settings.notify_pending) return { status: "skipped", items: 0 };
  const claimed = claimedNotificationSubjects(db, route);
  const fresh = listPendingDecisions(db).filter(item => !claimed.has(item.ref)).slice(0, PENDING_DIGEST_MAX_ITEMS);
  if (fresh.length === 0) return { status: "skipped", items: 0 };
  const newest = Math.max(...fresh.map((item) => Date.parse(item.created_at)).filter(Number.isFinite));
  if (Number.isFinite(newest) && now.getTime() - newest < PENDING_DIGEST_DEBOUNCE_MS) return { status: "debounced", items: fresh.length };
  const numbered = fresh.map((item) => ({ item, ref: assignContactRef(db, item.ref, now) }));
  const key = createHash("sha256").update(numbered.map(({ item }) => item.ref).sort().join("\n")).digest("hex").slice(0, 24);
  const result = sendContactMessage(db, {
    kind: "pending_digest",
    text: formatPendingDigest(numbered, Boolean(settings.user_id)),
    idempotencyKey: `pending_digest:${key}:${failedNotificationGeneration(db, route)}`,
    summary: `有 ${numbered.length} 件事等你决定`,
    payload: { refs: numbered.map(({ ref }) => ({ short_no: ref.short_no, action_id: ref.action_id })) },
    now
  });
  return { status: result.status, items: numbered.length };
}

export function formatPendingDigest(items: Array<{ item: PendingDecision; ref: ContactRef }>, commandsEnabled = true): string {
  const lines = items.slice(0, PENDING_DIGEST_MAX_ITEMS).map(({ item, ref }) => `#${ref.short_no} ${item.summary}`);
  if (items.length > PENDING_DIGEST_MAX_ITEMS) lines.push(`……还有 ${items.length - PENDING_DIGEST_MAX_ITEMS} 件，去网页 Attention 看`);
  return [`有 ${items.length} 件事等你决定：`, "", ...lines.flatMap((line) => [line, ""]), commandsEnabled ? COMMAND_HINT : "请在玄武网页的待你处理里查看和决定；绑定本人后可在这里回复编号。"].join("\n");
}
