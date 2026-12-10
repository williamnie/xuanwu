/**
 * TD-2 6.2：来源插件 send 作为 outbox 的一个投递目标，不新增写路径。
 *
 * - 入队只接受 ADR-0064 OutboundEnvelope：带 action_id、idempotency_key、action_gate_ref，
 *   authority 是 `human_approval`；唯一例外是 v0.4.0 M3 的事实类告知：`deterministic_policy`，且 action_gate_ref 必须是
 *   `fact_notice:` 开头。另支持已开工的分拣任务向钉钉原消息贴固定 OK 表情。
 * - 投递：认领（CAS）→ 再校验信封 → 调插件 send：
 *   - 已发出：标 sent，回执 provider_message_ref 存 provider_request_ref，并给已入库的回声补标 xuanwu_sent；
 *   - 没发出去：按 outbox 现有重试（首次 + 最多 2 次），幂等键不变；
 *   - 结果未知（退出码 3、超时）：标 unknown，进 Attention，**绝不重发**，由用户确认。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { claimSyncOutboxSending, markSyncOutboxFailed, markSyncOutboxRetry, markSyncOutboxSent } from "../../db/repositories/imReplyOutboxDispatch.ts";
import type { SyncOutboxRecord } from "../../db/repositories/imReplyOutboxTypes.ts";
import { markExternalEventXuanwuSent } from "../../db/repositories/inbox/inboxEvents.ts";
import { listPiGuardianAlerts, resolvePiGuardianAlert, upsertPiGuardianAlert } from "../../db/repositories/pi/guardianAlerts.ts";
import {
  enqueueSourcePluginSendRow, getSourcePluginSend, listDispatchableSourcePluginSends, listSourcePluginSendsByStatus, markSourcePluginSendUnknown,
  resolveSourcePluginSendUnknown
} from "../../db/repositories/sourcePluginOutbox.ts";
import { parseObject } from "../../util/json.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { validateOutboundEnvelope, type OutboundEnvelope } from "../channelConnectorContracts.ts";
import { SendNotStarted, sendRequestError, type SendOutcome, type SendRequest } from "./pluginActions.ts";
import { bt } from "../../i18n/text.ts";

export const SOURCE_PLUGIN_SEND_OPERATION = "message.send";
export const SOURCE_PLUGIN_SEND_UNKNOWN_ALERT = "source_plugin_send_unknown";
export const FACT_NOTICE_GATE_PREFIX = "fact_notice:";

export type SourcePluginSender = (source: string, request: SendRequest) => Promise<SendOutcome>;

/** 构造一条代发信封；调用方（Action Gate 批准后）提供批准引用与幂等键。 */
type SendEnvelopeInput = {
  source: string;
  replyTarget: Record<string, unknown>;
  text: string;
  quoteRef?: string;
  actionId: string;
  actionGateRef: string;
  idempotencyKey: string;
  correlationId?: string;
  occurredAt?: string;
  /** 事实类告知代发：由确定性检查放行，不是主人点的发送 */
  factNotice?: boolean;
};

export function buildSourcePluginSendEnvelope(input: SendEnvelopeInput): OutboundEnvelope {
  const authorization: OutboundEnvelope["authorization"] = input.factNotice
    ? { action_gate_ref: `${FACT_NOTICE_GATE_PREFIX}${input.actionGateRef}`, authority: "deterministic_policy", decision: "allow" }
    : { action_gate_ref: input.actionGateRef, authority: "human_approval", decision: "allow" };
  return pluginEnvelope(input, SOURCE_PLUGIN_SEND_OPERATION, authorization, {
    reply_target: input.replyTarget, text: input.text, ...(input.quoteRef ? { quote_ref: input.quoteRef } : {})
  });
}

const START_REACTION = "message.reaction.add";
export function buildIssueStartReactionEnvelope(issueId: number, eventId: number, conversationId: string, messageId: string): OutboundEnvelope {
  const actionId = `issue_start:${issueId}`;
  return pluginEnvelope({ source: "dingtalk", actionId, idempotencyKey: `issue-start-ok:${eventId}` }, START_REACTION,
    { action_gate_ref: actionId, authority: "deterministic_policy", decision: "allow" },
    { reply_target: { conversationId, messageId }, emoji: "OK" });
}

function pluginEnvelope(
  input: Pick<SendEnvelopeInput, "source" | "actionId" | "idempotencyKey" | "correlationId" | "occurredAt">,
  operation: string, authorization: OutboundEnvelope["authorization"], payload: OutboundEnvelope["payload"]
): OutboundEnvelope {
  return {
    audit: {
      action_id: input.actionId,
      correlation_id: input.correlationId ?? input.actionId,
      event_ref: `source-plugin-send:${input.source}:${input.idempotencyKey}`,
      idempotency_key: input.idempotencyKey,
      occurred_at: input.occurredAt ?? new Date().toISOString()
    },
    authorization,
    connector_id: input.source,
    idempotency_key: input.idempotencyKey,
    operation,
    payload,
    target: `source-plugin:${input.source}`
  };
}

/** 校验信封并转成插件 send 的 stdin；返回错误列表或请求。 */
export function sendRequestFromEnvelope(value: unknown, source?: string): { ok: true; request: SendRequest } | { ok: false; errors: string[] } {
  const conformance = validateOutboundEnvelope(value);
  if (!conformance.ok) return { ok: false, errors: conformance.errors };
  const envelope = value as OutboundEnvelope;
  const errors: string[] = [];
  const factNotice = envelope.authorization.authority === "deterministic_policy" && envelope.authorization.action_gate_ref.startsWith(FACT_NOTICE_GATE_PREFIX);
  const reaction = envelope.operation === START_REACTION;
  if (reaction) {
    if (envelope.connector_id !== "dingtalk" || envelope.payload.emoji !== "OK"
        || envelope.authorization.authority !== "deterministic_policy"
        || !/^issue_start:[1-9]\d*$/.test(envelope.authorization.action_gate_ref)) errors.push("invalid issue start reaction");
  } else {
    if (envelope.authorization.authority !== "human_approval" && !factNotice) errors.push("source plugin send requires human_approval authority");
    if (envelope.operation !== SOURCE_PLUGIN_SEND_OPERATION) errors.push(`operation must be ${SOURCE_PLUGIN_SEND_OPERATION}`);
  }
  if (envelope.idempotency_key !== envelope.audit.idempotency_key) errors.push("idempotency_key must match audit.idempotency_key");
  if (source !== undefined && envelope.connector_id !== source) errors.push("connector_id does not match outbox source");
  const payload = envelope.payload;
  const request: SendRequest = {
    idempotency_key: envelope.idempotency_key,
    reply_target: payload.reply_target as Record<string, unknown>,
    ...(reaction ? { reaction: "OK" as const } : {}),
    text: typeof payload.text === "string" ? payload.text : "",
    quote_ref: typeof payload.quote_ref === "string" ? payload.quote_ref : undefined
  };
  const requestError = sendRequestError(request);
  if (requestError !== "") errors.push(requestError);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, request };
}

export class SourcePluginSendRejected extends Error {
  constructor(readonly errors: string[]) {
    super(`source plugin send rejected: ${errors.join("; ")}`);
  }
}

/** 入队：不合格的信封直接拒绝；同一幂等键重复入队返回已有行。 */
export function enqueueSourcePluginSend(db: RunnerDatabase, envelope: OutboundEnvelope, input: { createdBy?: string; now?: Date } = {}): {
  record: SyncOutboxRecord; created: boolean;
} {
  const checked = sendRequestFromEnvelope(envelope);
  if (!checked.ok) throw new SourcePluginSendRejected(checked.errors);
  return enqueueSourcePluginSendRow(db, {
    source: envelope.connector_id,
    dedupeKey: envelope.idempotency_key,
    content: checked.request.reaction || checked.request.text,
    payloadJson: JSON.stringify(envelope),
    correlationId: envelope.audit.correlation_id,
    approvalRef: envelope.authorization.action_gate_ref,
    createdBy: input.createdBy
  }, input.now);
}

export type SourcePluginDispatchResult = { processed: number; sent: number; retry: number; failed: number; unknown: number; skipped: number };

export async function dispatchSourcePluginOutbox(options: {
  db: RunnerDatabase;
  send: SourcePluginSender;
  now?: () => Date;
  limit?: number;
  source?: string;
}): Promise<SourcePluginDispatchResult> {
  const now = options.now ?? (() => new Date());
  const result: SourcePluginDispatchResult = { processed: 0, sent: 0, retry: 0, failed: 0, unknown: 0, skipped: 0 };
  for (const candidate of listDispatchableSourcePluginSends(options.db, { now: now(), limit: options.limit, source: options.source })) {
    const claimed = claimSyncOutboxSending(options.db, candidate.id, now());
    if (!claimed) { result.skipped += 1; continue; }
    result.processed += 1;
    await deliverOne(options.db, claimed, options.send, now, result);
  }
  return result;
}

async function deliverOne(
  db: RunnerDatabase, row: SyncOutboxRecord, send: SourcePluginSender, now: () => Date, result: SourcePluginDispatchResult
): Promise<void> {
  let envelope: unknown;
  try {
    envelope = JSON.parse(row.payload_json);
  } catch {
    envelope = null;
  }
  const checked = sendRequestFromEnvelope(envelope, row.source);
  if (!checked.ok) {
    markSyncOutboxFailed(db, row.id, { error: `invalid outbound envelope: ${checked.errors.join("; ")}`, timestamp: now() });
    result.failed += 1;
    return;
  }
  let outcome: SendOutcome;
  try {
    outcome = await send(row.source, checked.request);
  } catch (error) {
    // 调用插件之前的错误（插件未运行、设置无法解析）走 send 外层；进程已起之后的异常一律算结果未知。
    outcome = error instanceof SendNotStarted
      ? { kind: "failed", reason: error.message }
      : { kind: "unknown", reason: `send threw: ${error instanceof Error ? error.message : String(error)}` };
  }
  const at = now();
  switch (outcome.kind) {
    case "sent": {
      const ref = checked.request.reaction ? "" : outcome.providerMessageRef;
      markSyncOutboxSent(db, row.id, { providerRequestRef: ref, resultJson: JSON.stringify({ provider_message_ref: ref }), timestamp: at });
      if (ref) markExternalEventXuanwuSent(db, row.source, ref);
      result.sent += 1;
      return;
    }
    case "failed": {
      const next = markSyncOutboxRetry(db, row.id, { error: redactSensitiveText(outcome.reason), timestamp: at });
      if (next.status === "failed") result.failed += 1;
      else result.retry += 1;
      return;
    }
    case "unknown":
      markUnknown(db, row, outcome.reason, at);
      result.unknown += 1;
  }
}

function markUnknown(db: RunnerDatabase, row: SyncOutboxRecord, rawReason: string, at: Date): void {
  const reason = redactSensitiveText(rawReason);
  const alert = upsertPiGuardianAlert(db, {
    alert_type: SOURCE_PLUGIN_SEND_UNKNOWN_ALERT,
    run_group_id: unknownAlertGroup(row.id),
    severity: "high",
    message: bt("b.integrations.sourcePlugins.pluginOutbox.1", { source: row.source }),
    evidence_json: JSON.stringify({ outbox_id: row.id, source: row.source, idempotency_key: row.dedupe_key, reason, text_preview: row.content.slice(0, 200) })
  });
  markSourcePluginSendUnknown(db, row.id, { error: reason, attentionRef: `pi_guardian_alerts:${alert.id}`, now: at });
}

/**
 * 宿主在投递中途退出时，行会停在 sending：插件可能已经发出，按结果未知处理（进 Attention，不重发）。
 * 只在运行时启动、尚未开始投递时调用。返回处理条数。
 */
export function recoverInterruptedSourcePluginSends(db: RunnerDatabase, now = new Date()): number {
  const rows = listSourcePluginSendsByStatus(db, "sending");
  for (const row of rows) markUnknown(db, row, "host stopped while send was in flight", now);
  return rows.length;
}

/**
 * 用户确认结果未知的代发：`sent` 标已发出（可附消息 id 用于回声标记），`not_sent` 标失败。
 * 两者都不会自动重发；同时关闭对应的 Attention。
 */
export function confirmSourcePluginSend(
  db: RunnerDatabase, outboxId: number, outcome: "sent" | "not_sent", input: { providerRef?: string; actor?: string; now?: Date } = {}
): boolean {
  const row = getSourcePluginSend(db, outboxId);
  if (!row || row.status !== "unknown") return false;
  // 表情没有新消息 ID；即便人工补确认，也不能把对方原消息标为玄武发送。
  if (input.providerRef && parseObject(row.payload_json).operation === START_REACTION) input = { ...input, providerRef: "" };
  const changed = resolveSourcePluginSendUnknown(db, outboxId, outcome, input);
  if (!changed) return false;
  if (outcome === "sent" && input.providerRef) markExternalEventXuanwuSent(db, row.source, input.providerRef);
  for (const alert of listPiGuardianAlerts(db, { alertType: SOURCE_PLUGIN_SEND_UNKNOWN_ALERT, status: "open" })) {
    if (alert.run_group_id === unknownAlertGroup(outboxId)) resolvePiGuardianAlert(db, alert.id);
  }
  return true;
}

function unknownAlertGroup(outboxId: number): string {
  return `source-plugin-send:${outboxId}`;
}
