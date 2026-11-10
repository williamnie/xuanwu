/**
 * TD-2 7.1 SourceEventSink：一行插件输出 → 校验 → ADR-0064 InboundEnvelope → TD-1 inboxIngest。
 * 宿主按插件实例 id 填 source（插件不能冒充别的来源），trust_level 固定 untrusted（由 inboxIngest 写）。
 * 入库是同步事务，所以处理完一行即已落库；游标是否保存由 Supervisor 按 poll / stream 规则决定。
 */
import { fillInboxGroupName } from "../../db/repositories/inbox/inboxChats.ts";
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { validateInboundEnvelope, type InboundEnvelope } from "../channelConnectorContracts.ts";
import { isSourcePluginSentRef } from "../../db/repositories/sourcePluginOutbox.ts";
import { ingestInboxEvent, type InboxIngestResult } from "../../pi/inbox/inboxIngest.ts";
import type { PluginDefaultTiers } from "../../pi/inbox/inboxTier.ts";
import { validateSourceEventLine, type SourceEventLine } from "../../pi/inbox/sourceEvent.ts";

export const CURSOR_MAX_BYTES = 4096;
export const PLUGIN_STATUS_STATES = ["connected", "reconnecting", "auth_required"] as const;
export type PluginStatusState = typeof PLUGIN_STATUS_STATES[number];

export type SinkOutcome =
  | { kind: "event"; result: InboxIngestResult }
  | { kind: "chat_label" }
  | { kind: "cursor"; cursor: string }
  | { kind: "status"; state: PluginStatusState; detail: string }
  | { kind: "invalid"; reason: string }
  /** 校验通过但入库失败（数据库错误等）；该事件没有落库 */
  | { kind: "error"; error: string };

/**
 * history 读回：origin = history，默认只当上下文。
 * 断档补拉传 allowPending = true 与 pendingWindow：只有发生在断档区间内的消息可标 pending，
 * 插件多返回的区间外旧消息仍只当上下文（避免把早已过去的消息送去分拣）。
 */
export type SinkIngestMode = { origin?: "" | "history"; allowPending?: boolean; pendingWindow?: { start: string; end: string } };

export type SourceEventSinkOptions = {
  db: RunnerDatabase;
  /** 插件实例 id，即 Inbox 的 source */
  source: string;
  selfIds: () => Iterable<string>;
  defaultTiers?: PluginDefaultTiers;
  /** 入库时钟上限；回放可传虚拟时钟 */
  now?: () => Date;
  /** 新消息入库后通知（TD-1 11.3：会话列表变化经 SSE 推给前端）；通知失败不影响入库 */
  onChatChanged?: (inboxChatId: number) => void;
};

export class SourceEventSink {
  constructor(private readonly options: SourceEventSinkOptions) {}

  handleLine(text: string, mode: SinkIngestMode = {}): SinkOutcome {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: "invalid", reason: "invalid_json" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "invalid", reason: "not_an_object" };
    const line = parsed as Record<string, unknown>;
    if (line.type === "chat_label") {
      const key = typeof line.key === "string" ? line.key.trim() : "";
      const name = typeof line.name === "string" ? line.name.trim().slice(0, 80) : "";
      if (!key || !name || key.length > 512 || name === key) return { kind: "invalid", reason: "invalid_chat_label" };
      try {
        for (const id of fillInboxGroupName(this.options.db, this.options.source, key, name)) {
          try { this.options.onChatChanged?.(id); } catch { /* 通知失败不影响入库 */ }
        }
        return { kind: "chat_label" };
      } catch (error) { return { kind: "error", error: error instanceof Error ? error.message : String(error) }; }
    }
    if (line.type === "cursor") return cursorLine(line.cursor);
    if (line.type === "status") return statusLine(line);
    if (line.type !== undefined && line.type !== "event") return { kind: "invalid", reason: "unknown_type" };
    const validation = validateSourceEventLine(line);
    if (!validation.ok) return { kind: "invalid", reason: validation.reason };
    return this.ingest(validation.event, mode);
  }

  /**
   * 已校验的事件入库（history、断档补拉复用）。
   * 回执里出现过的消息 id（玄武代发的回声）标 `origin = xuanwu_sent`，优先于 history。
   */
  ingest(event: SourceEventLine, mode: SinkIngestMode = {}): SinkOutcome {
    const envelope = toInboundEnvelope(this.options.source, event);
    const conformance = validateInboundEnvelope(envelope);
    if (!conformance.ok) return { kind: "invalid", reason: `envelope: ${conformance.errors.join("; ")}` };
    try {
      const echo = isSourcePluginSentRef(this.options.db, this.options.source, event.id);
      const result = ingestInboxEvent(this.options.db, envelope.payload as unknown as SourceEventLine, {
        source: this.options.source,
        selfIds: this.options.selfIds(),
        pluginDefaultTiers: this.options.defaultTiers,
        now: this.options.now?.(),
        origin: echo ? "xuanwu_sent" : mode.origin ?? "",
        allowPending: (mode.allowPending ?? mode.origin !== "history") && inWindow(event.occurred_at, mode.pendingWindow)
      });
      if (result.status === "stored") {
        try { this.options.onChatChanged?.(result.inboxChatId); } catch { /* 通知失败不影响入库 */ }
      }
      return { kind: "event", result };
    } catch (error) {
      return { kind: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** TD-2 5.2 第 3 步：事件转为 ADR-0064 InboundEnvelope（event_type = message）。 */
export function toInboundEnvelope(source: string, event: SourceEventLine): InboundEnvelope {
  const key = event.id.length <= 256 ? event.id : `sha256:${createHash("sha256").update(event.id).digest("hex")}`;
  return {
    audit: {
      action_id: `inbound:${source}`,
      correlation_id: `${source}:${event.chat.key}`.slice(0, 256),
      event_ref: `${source}:${event.id}`,
      idempotency_key: key,
      occurred_at: event.occurred_at
    },
    connector_id: source,
    event_id: event.id,
    event_type: "message",
    occurred_at: event.occurred_at,
    payload: event as unknown as Record<string, unknown>,
    source
  };
}

function cursorLine(value: unknown): SinkOutcome {
  if (typeof value !== "string" || value === "") return { kind: "invalid", reason: "invalid_cursor" };
  if (Buffer.byteLength(value, "utf8") > CURSOR_MAX_BYTES) return { kind: "invalid", reason: "cursor_too_large" };
  return { kind: "cursor", cursor: value };
}

function statusLine(line: Record<string, unknown>): SinkOutcome {
  const state = line.state;
  if (typeof state !== "string" || !(PLUGIN_STATUS_STATES as readonly string[]).includes(state)) {
    return { kind: "invalid", reason: "invalid_status" };
  }
  const detail = typeof line.detail === "string" ? line.detail.slice(0, 500) : "";
  return { kind: "status", state: state as PluginStatusState, detail };
}

function inWindow(occurredAt: string, window?: { start: string; end: string }): boolean {
  if (!window) return true;
  const at = Date.parse(occurredAt);
  return at >= Date.parse(window.start) && at <= Date.parse(window.end);
}
