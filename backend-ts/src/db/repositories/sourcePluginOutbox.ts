/**
 * TD-2 6.2：来源插件代发复用 `sync_outbox`，`operation_kind = source_plugin_send`。
 * 一行 = 一个已经过 Action Gate 批准的 ADR-0064 OutboundEnvelope（存在 payload_json），
 * `dedupe_key` = 信封的 idempotency_key（唯一），`provider_request_ref` = 插件回执的 provider_message_ref。
 *
 * 状态：queued → sending → sent | retry | failed | unknown。
 * `unknown`（插件退出码 3 或超时）不可被认领，绝不自动重发，只能由用户确认为已发 / 未发。
 * 认领与 sent / retry / failed 迁移复用 imReplyOutboxDispatch 的通用函数（它们按 id 操作，不看 operation_kind）。
 */
import type { RunnerDatabase } from "../database.ts";
import { getSyncOutbox } from "./imReplyOutbox.ts";
import type { SyncOutboxRecord } from "./imReplyOutboxTypes.ts";

export const SOURCE_PLUGIN_SEND_KIND = "source_plugin_send";
/** 首次 + 最多 2 次重试（TD-2 6.2，与 outbox 现有默认 max_attempts = 3 一致）。 */
export const SOURCE_PLUGIN_SEND_MAX_ATTEMPTS = 3;

export type SourcePluginSendInsert = {
  source: string;
  dedupeKey: string;
  content: string;
  payloadJson: string;
  correlationId: string;
  approvalRef: string;
  createdBy?: string;
};

/** 写入一条待投递；同一 (source, 幂等键) 已存在时返回已有行，不重复入队。 */
export function enqueueSourcePluginSendRow(
  db: RunnerDatabase, input: SourcePluginSendInsert, now = new Date()
): { record: SyncOutboxRecord; created: boolean } {
  const at = now.toISOString();
  const result = db.sqlite.run(
    `insert or ignore into sync_outbox (source, operation_kind, dedupe_key, content, payload_json, correlation_id,
       approval_action_id, status, risk, created_by, max_attempts, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, 'queued', 'low', ?, ?, ?, ?)`,
    [input.source, SOURCE_PLUGIN_SEND_KIND, input.dedupeKey, input.content, input.payloadJson, input.correlationId,
      input.approvalRef, input.createdBy ?? "pi", SOURCE_PLUGIN_SEND_MAX_ATTEMPTS, at, at]
  );
  const record = findSourcePluginSendByDedupe(db, input.source, input.dedupeKey);
  if (!record) throw new Error("source plugin send row missing after insert");
  return { record, created: Number(result.changes ?? 0) > 0 };
}

export function findSourcePluginSendByDedupe(db: RunnerDatabase, source: string, dedupeKey: string): SyncOutboxRecord | null {
  const row = db.sqlite.query<{ id: number }, [string, string, string]>(
    "select id from sync_outbox where source=? and operation_kind=? and dedupe_key=? limit 1"
  ).get(source, SOURCE_PLUGIN_SEND_KIND, dedupeKey);
  return row ? getSyncOutbox(db, row.id) : null;
}

export function getSourcePluginSend(db: RunnerDatabase, id: number): SyncOutboxRecord | null {
  const record = getSyncOutbox(db, id);
  return record && record.operation_kind === SOURCE_PLUGIN_SEND_KIND ? record : null;
}

/** 可认领的行：queued / retry 且冷却已过、没有回执。 */
export function listDispatchableSourcePluginSends(
  db: RunnerDatabase, options: { now?: Date; limit?: number; source?: string } = {}
): SyncOutboxRecord[] {
  const now = (options.now ?? new Date()).toISOString();
  const args: Array<string | number> = [SOURCE_PLUGIN_SEND_KIND, now];
  let where = "";
  if (options.source) { where = " and source=?"; args.push(options.source); }
  args.push(options.limit ?? 20);
  return db.sqlite.query<{ id: number }, Array<string | number>>(
    `select id from sync_outbox
     where operation_kind=? and status in ('queued', 'retry') and provider_request_ref=''
       and (cooldown_until='' or cooldown_until<=?)${where}
     order by created_at asc, id asc limit ?`
  ).all(...args).map((row) => getSyncOutbox(db, row.id)).filter((row): row is SyncOutboxRecord => row !== null);
}

export function listSourcePluginSendsByStatus(db: RunnerDatabase, status: string): SyncOutboxRecord[] {
  return db.sqlite.query<{ id: number }, [string, string]>(
    "select id from sync_outbox where operation_kind=? and status=? order by id"
  ).all(SOURCE_PLUGIN_SEND_KIND, status).map((row) => getSyncOutbox(db, row.id)).filter((row): row is SyncOutboxRecord => row !== null);
}

/** 结果未知：不可再认领，等用户确认。 */
export function markSourcePluginSendUnknown(db: RunnerDatabase, id: number, input: { error: string; attentionRef: string; now?: Date }): void {
  db.sqlite.run(
    `update sync_outbox set status='unknown', last_error=?, attention_ref=?, cooldown_until='', retry_after_seconds=0, updated_at=?
     where id=? and operation_kind=?`,
    [input.error.slice(0, 2000), input.attentionRef, (input.now ?? new Date()).toISOString(), id, SOURCE_PLUGIN_SEND_KIND]
  );
}

/**
 * 用户确认结果未知的发送：`sent` → 已发出；`not_sent` → failed（不会自动重发；要重发需新的批准与幂等键）。
 * 只对 unknown 行生效，返回是否更新。
 */
export function resolveSourcePluginSendUnknown(
  db: RunnerDatabase, id: number, outcome: "sent" | "not_sent", input: { providerRef?: string; actor?: string; now?: Date } = {}
): boolean {
  const at = (input.now ?? new Date()).toISOString();
  const note = `resolved by ${input.actor ?? "user"}: ${outcome}`;
  const changes = outcome === "sent"
    ? db.sqlite.run(
      `update sync_outbox set status='sent', sent_at=?, provider_request_ref=?, last_error=?, updated_at=?
       where id=? and operation_kind=? and status='unknown'`,
      [at, (input.providerRef ?? "").trim(), note, at, id, SOURCE_PLUGIN_SEND_KIND]
    ).changes
    : db.sqlite.run(
      `update sync_outbox set status='failed', last_error=?, updated_at=? where id=? and operation_kind=? and status='unknown'`,
      [note, at, id, SOURCE_PLUGIN_SEND_KIND]
    ).changes;
  return Number(changes ?? 0) > 0;
}

/** 回声匹配：某来源的某条消息 id 是否是玄武代发的回执。 */
export function isSourcePluginSentRef(db: RunnerDatabase, source: string, providerRef: string): boolean {
  if (providerRef.trim() === "") return false;
  return db.sqlite.query<{ n: number }, [string, string, string]>(
    "select count(*) as n from sync_outbox where source=? and operation_kind=? and provider_request_ref=?"
  ).get(source, SOURCE_PLUGIN_SEND_KIND, providerRef.trim())!.n > 0;
}
