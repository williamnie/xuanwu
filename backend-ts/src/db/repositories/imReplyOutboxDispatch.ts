import type { RunnerDatabase } from "../database.ts";
import { integerRow, positiveID, requiredString, safeContent } from "./imReplyOutboxSupport.ts";
import { getSyncOutbox, mapOutbox } from "./imReplyOutbox.ts";
import type { SyncOutboxRecord } from "./imReplyOutboxTypes.ts";
import { optionalString, cleanString as cleanValue } from "../../util/values.ts";
import type { SQLValue } from "../sql.ts";

const OUTBOX_COLUMNS = `id, source, reply_draft_id, external_event_id, issue_id,
  target_chat_id, target_thread_id, target_message_id, content, status, risk,
  created_by, approval_action_id, attempt_count, cooldown_until, feishu_message_id,
  last_error, max_attempts, retry_after_seconds, sent_at, created_at, updated_at,
  provider_request_ref, result_json, operation_kind, dedupe_key, payload_json, correlation_id`;

type StatusPatch = {
  cooldown_until?: string;
  feishu_message_id?: string;
  last_error?: string;
  provider_request_ref?: string;
  result_json?: string;
  retry_after_seconds?: number;
  sent_at?: string;
  status: string;
};

export function listDispatchableSyncOutbox(db: RunnerDatabase, options: {
  id?: number;
  limit?: number;
  now?: Date;
  source?: string;
} = {}): SyncOutboxRecord[] {
  const now = (options.now ?? new Date()).toISOString();
  const limit = positiveLimit(options.limit);
  const source = cleanValue(options.source);
  const id = positiveID(options.id) ? options.id as number : 0;
  const args: SQLValue[] = [now];
  const clauses: string[] = [];
  if (source !== "") { clauses.push("source=?"); args.push(source); }
  if (id > 0) { clauses.push("id=?"); args.push(id); }
  args.push(limit);
  const where = clauses.length === 0 ? "" : ` and ${clauses.join(" and ")}`;
  return db.sqlite.query<Record<string, unknown>, SQLValue[]>(
    `select ${OUTBOX_COLUMNS} from sync_outbox
     where operation_kind='im_reply' and status in ('pending', 'queued', 'retry') and provider_request_ref=''
       and (cooldown_until='' or cooldown_until<=?)${where}
     order by created_at asc, id asc limit ?`
  ).all(...args).map(mapOutbox);
}

export function claimSyncOutboxSending(
  db: RunnerDatabase,
  id: number,
  timestamp = new Date()
): SyncOutboxRecord | null {
  return db.transaction(() => {
    const outbox = getSyncOutbox(db, id);
    if (!outbox || !claimable(outbox, timestamp)) return null;
    db.sqlite.run(`update sync_outbox set status='sending', attempt_count=attempt_count+1,
      last_error='', retry_after_seconds=0, updated_at=? where id=?`, [timestamp.toISOString(), id]);
    return getSyncOutbox(db, id);
  }).immediate();
}

/**
 * Authoritative sent transition. `providerRequestRef` is the receipt authority;
 * `resultJson` must be a bounded provider-neutral receipt payload. During the
 * W1 compatibility window the legacy `feishu_message_id` carrier is dual-written
 * for Feishu rows so pre-cutover readers keep working.
 */
export function markSyncOutboxSent(
  db: RunnerDatabase,
  id: number,
  input: { providerRequestRef: string; resultJson?: string; timestamp?: Date }
): SyncOutboxRecord {
  const timestamp = input.timestamp ?? new Date();
  const providerRequestRef = cleanValue(input.providerRequestRef);
  const row = mustGetSyncOutbox(db, id);
  const legacyCarrier = row.source === "feishu" ? providerRequestRef : "";
  updateOutboxStatus(db, id, {
    cooldown_until: "",
    feishu_message_id: legacyCarrier,
    last_error: "",
    provider_request_ref: providerRequestRef,
    result_json: cleanValue(input.resultJson),
    retry_after_seconds: 0,
    sent_at: timestamp.toISOString(),
    status: "sent"
  }, timestamp);
  return mustGetSyncOutbox(db, id);
}

/**
 * One-way receipt backfill: promote the legacy `feishu_message_id` carrier to
 * the authoritative `provider_request_ref` for historical im_reply rows. The
 * legacy column is intentionally left intact (compat carrier, removed only by
 * a separate destructive migration). Idempotent and safe to rerun; returns the
 * number of rows updated by this run.
 */
export function backfillImReplyProviderRequestRef(db: RunnerDatabase): number {
  const result = db.sqlite.run(
    `update sync_outbox set provider_request_ref=feishu_message_id
     where operation_kind='im_reply' and provider_request_ref='' and feishu_message_id<>''`
  );
  return Number(result.changes ?? 0);
}

/** Rows still carrying a receipt only in the legacy column (should trend to 0 after backfill). */
export function countImReplyLegacyOnlyReceipts(db: RunnerDatabase): number {
  return db.sqlite.query<{ count: number }, []>(
    `select count(*) as count from sync_outbox
     where operation_kind='im_reply' and provider_request_ref='' and feishu_message_id<>''`
  ).get()?.count ?? 0;
}

export function markSyncOutboxFailed(
  db: RunnerDatabase,
  id: number,
  input: { error: string; timestamp?: Date }
): SyncOutboxRecord {
  const timestamp = input.timestamp ?? new Date();
  updateOutboxStatus(db, id, {
    cooldown_until: "",
    last_error: safeContent(input.error),
    retry_after_seconds: 0,
    status: "failed"
  }, timestamp);
  return mustGetSyncOutbox(db, id);
}

export function markSyncOutboxRetry(
  db: RunnerDatabase,
  id: number,
  input: { error: string; retryAfterSeconds?: number; timestamp?: Date }
): SyncOutboxRecord {
  const timestamp = input.timestamp ?? new Date();
  const current = mustGetSyncOutbox(db, id);
  if (current.attempt_count >= current.max_attempts) {
    return markSyncOutboxFailed(db, id, { error: input.error, timestamp });
  }
  const seconds = positiveRetrySeconds(input.retryAfterSeconds);
  updateOutboxStatus(db, id, {
    cooldown_until: new Date(timestamp.getTime() + seconds * 1000).toISOString(),
    last_error: safeContent(input.error),
    retry_after_seconds: seconds,
    status: "retry"
  }, timestamp);
  return mustGetSyncOutbox(db, id);
}

function mustGetSyncOutbox(db: RunnerDatabase, id: number): SyncOutboxRecord {
  const outbox = getSyncOutbox(db, id);
  if (!outbox) throw new Error("sync outbox not found");
  return outbox;
}

function updateOutboxStatus(db: RunnerDatabase, id: number, patch: StatusPatch, timestamp: Date): void {
  if (!positiveID(id)) throw new Error("sync outbox id is required");
  db.sqlite.run(`update sync_outbox set status=?, cooldown_until=?, feishu_message_id=?,
    last_error=?, retry_after_seconds=?, sent_at=?, provider_request_ref=?, result_json=?, updated_at=? where id=?`, [
    patch.status, patch.cooldown_until ?? "", patch.feishu_message_id ?? "",
    patch.last_error ?? "", patch.retry_after_seconds ?? 0, patch.sent_at ?? "",
    patch.provider_request_ref ?? "", patch.result_json ?? "",
    timestamp.toISOString(), id
  ]);
}

function claimable(outbox: SyncOutboxRecord, timestamp: Date): boolean {
  if (!["pending", "queued", "retry"].includes(outbox.status)) return false;
  if (outbox.provider_request_ref !== "") return false;
  return outbox.cooldown_until === "" || outbox.cooldown_until <= timestamp.toISOString();
}

function positiveLimit(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 20;
}

function positiveRetrySeconds(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 10;
}
