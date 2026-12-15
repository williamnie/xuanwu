/**
 * TD-1 5.1：把一条已通过 TD-2 合同校验的 SourceEventLine 按会话入库。
 * 只负责入库、档位、本人校验与会话状态 / due_at；调度与分拣在 S4/S5。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createExternalEvent, findExternalEventByDedupe } from "../../db/repositories/externalEvents.ts";
import { upsertInboxChat, updateInboxChatActivity, type InboxChatActivityPatch, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey, setExternalEventInboxFields } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson, upsertInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import type { InboxEventOrigin, InboxEventStatus, InboxTier } from "../../db/repositories/inbox/inboxTypes.ts";
import { resolveInboxTier, verifyIsSelf, type PluginDefaultTiers, type TierResolution } from "./inboxTier.ts";
import { isSystemAccountChat } from "./systemAccounts.ts";
import type { SourceEventLine } from "./sourceEvent.ts";
import { promoteDuplicateMention } from "./inboxDuplicateMention.ts";
import { closeReviewsOnSelfReply, supersedeDraftsOnSelfReply } from "./selfReplySupersede.ts";

import { DEFAULT_QUIET_SEC, DEFAULT_MAX_WAIT_SEC, effectiveQuietWindow } from "./quietWindow.ts";
import { clampIso as clampTime } from "./inboxScheduler.ts";
import { bt } from "../../i18n/text.ts";
export { DEFAULT_QUIET_SEC, DEFAULT_MAX_WAIT_SEC } from "./quietWindow.ts";

export type InboxIngestOptions = {
  /** 插件实例 id，写入 external_events.source 与 inbox_chats.source */
  source: string;
  /** 插件设置里 role=self_id 的值（TD-2 `PluginRegistry.selfIds(source)`） */
  selfIds?: Iterable<string>;
  pluginDefaultTiers?: PluginDefaultTiers;
  quietSec?: number;
  maxWaitSec?: number;
  /** 计算 due_at 的时钟上限；插件时间超前时以此为准。回放可传入虚拟时钟。 */
  now?: Date;
  /** TD-2 5.4 / 6.1：'' 实时推送；history 读回；xuanwu_sent 代发回声 */
  origin?: InboxEventOrigin;
  /**
   * 是否允许标 pending。缺省时 origin = history 为 false（history 读回一律 context），其余为 true。
   * 断档补拉（TD-2 7.4）显式传 true：补回的他人消息按档位进入分拣。
   */
  allowPending?: boolean;
};

export type InboxIngestResult =
  | { status: "duplicate"; eventId: number; inboxChatId: number }
  | { status: "excluded"; inboxChatId: number; tier: TierResolution }
  | {
    status: "stored";
    eventId: number;
    inboxChatId: number;
    inboxStatus: Extract<InboxEventStatus, "pending" | "context">;
    origin: InboxEventOrigin;
    isSelf: boolean;
    /** 插件给 false、宿主按本人 ID 改为 true；调用方应记诊断 */
    selfCorrected: boolean;
    tier: TierResolution;
    chat: InboxChatRecord;
  };

export function ingestInboxEvent(db: RunnerDatabase, event: SourceEventLine, options: InboxIngestOptions): InboxIngestResult {
  const source = options.source.trim();
  if (source === "") throw new Error("inbox ingest requires source");
  const now = options.now ?? new Date();
  return db.transaction(() => ingestInside(db, event, { ...options, source }, now)).immediate();
}

function ingestInside(db: RunnerDatabase, event: SourceEventLine, options: InboxIngestOptions, now: Date): InboxIngestResult {
  const existing = findExternalEventByDedupe(db, options.source, event.id);
  if (existing) {
    const { inboxChatId, promoted } = promoteDuplicateMention(db, existing.id, event, options);
    if (promoted) updateInboxChatActivity(db, inboxChatId, nextChatActivity(promoted.chat, {
      at: clampTime(promoted.occurredAt, now), isSelf: false, pending: true,
      ...effectiveQuietWindow(db, promoted.chat, options)
    }), now);
    return { status: "duplicate", eventId: existing.id, inboxChatId };
  }

  const self = verifyIsSelf(event.is_self, event.sender.key, options.selfIds ?? []);
  // 单聊的名字和回复目标都是对方：插件没认出本人时会拿本人的名字和 ID 填进去，宿主校正后都不用（personal-agent-experience 10.3）。
  const ownLine = self.corrected && event.chat.type === "direct";
  const label = ownLine ? "" : event.chat.label;
  const chat = upsertInboxChat(db, {
    source: options.source,
    chat_key: event.chat.key,
    thread_key: event.thread_key,
    chat_type: event.chat.type,
    label,
    reply_target: ownLine ? undefined : event.reply_target
  }, now);

  const tier = resolveInboxTier({
    chatType: chat.chat_type,
    chatOverride: chat.tier_override,
    personOverride: personOverride(db, options.source, chat, event.sender.key, self.isSelf),
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, self.isSelf ? "" : event.sender.name),
    pluginDefaults: options.pluginDefaultTiers
  });
  if (tier.tier === "excluded") return { status: "excluded", inboxChatId: chat.id, tier };

  const stored = createExternalEvent(db, {
    source: options.source,
    provider: options.source,
    external_id: event.id,
    dedupe_key: event.id,
    event_type: "message",
    occurred_at: event.occurred_at,
    actor: event.sender.name,
    content: event.text.trim() === "" ? bt("b.pi.inbox.inboxIngest.1") : event.text,
    trust_level: "untrusted",
    // 附件只记元数据和插件的取法 ref，文件在用到时才取（personal-agent-experience 10.4）
    attachments: (event.attachments ?? []).map((item) => ({ kind: item.kind, name: item.name, remote_ref: item.ref })),
    raw_json: event,
    normalized_message: {
      chat: event.chat,
      thread_key: event.thread_key,
      sender: event.sender,
      plugin_is_self: event.is_self,
      is_self: self.isSelf,
      truncated: event.truncated,
      hints: event.hints,
      url: event.url
    }
  }, now);
  const origin = options.origin ?? "";
  const allowPending = options.allowPending ?? origin !== "history";
  const shouldTriage = tier.tier === "triage" || (tier.tier === "context_only" && event.hints?.mentions_self === true);
  const inboxStatus: "pending" | "context" = allowPending && shouldTriage && !self.isSelf ? "pending" : "context";
  setExternalEventInboxFields(db, stored.id, {
    inbox_chat_id: chat.id, sender_key: event.sender.key, is_self: self.isSelf, inbox_status: inboxStatus, origin
  });

  // 收全部群消息时，只把单聊过你或 @ 过你的人当联系人，不把全群的人都放进圈子。
  if (!self.isSelf && (chat.chat_type === "direct" || inboxStatus === "pending" || event.hints?.mentions_self === true)) {
    upsertInboxPerson(db, { source: options.source, person_key: event.sender.key, display_name: event.sender.name }, now);
  }

  const patch = nextChatActivity(chat, {
    at: clampTime(event.occurred_at, now),
    isSelf: self.isSelf,
    pending: inboxStatus === "pending",
    ...effectiveQuietWindow(db, chat, options)
  });
  updateInboxChatActivity(db, chat.id, patch, now);
  if (self.isSelf) {
    const reply = { content: event.text, actor: event.sender.name };
    supersedeDraftsOnSelfReply(db, chat.id, clampTime(event.occurred_at, now), reply);
    closeReviewsOnSelfReply(db, chat.id, clampTime(event.occurred_at, now), reply);
  }
  return {
    status: "stored", eventId: stored.id, inboxChatId: chat.id, inboxStatus, origin,
    isSelf: self.isSelf, selfCorrected: self.corrected, tier, chat: { ...chat, ...patch }
  };
}

/** 人的显式档位：群里看发送方；单聊看对方（本人发言时取该会话最近的非本人发送方）。 */
function personOverride(db: RunnerDatabase, source: string, chat: InboxChatRecord, senderKey: string, isSelf: boolean): InboxTier | "" {
  const key = !isSelf ? senderKey : chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  if (key === "") return "";
  return findInboxPerson(db, source, key)?.tier_override ?? "";
}

export type ChatActivityInput = {
  /** 消息时间（ISO），已按时钟上限截断 */
  at: string;
  isSelf: boolean;
  /** 本条入库为 pending（triage 或 context_only 中 @ 本人的他人消息） */
  pending: boolean;
  quietSec: number;
  maxWaitSec: number;
};

/**
 * TD-1 5.2 的入库侧状态更新：
 * - 任何入库消息都推进 last_event_at，从而推迟 due_at（本人消息也一样）；
 * - 只有 pending 消息能让 idle 会话进入 collecting，并在首次时记 pending_since；
 * - triaging / waiting_model / failed 不在入库时改变状态（由调度器处理），但 pending_since 与 due_at 仍维护；
 * - 处于失败退避（collecting 且 attempts>0）、failed 或 waiting_model 时，due_at 只会推后，不会被新消息提前。
 */
export function nextChatActivity(chat: InboxChatRecord, input: ChatActivityInput): InboxChatActivityPatch {
  const lastEventAt = maxIso(chat.last_event_at, input.at);
  const patch: InboxChatActivityPatch = { last_event_at: lastEventAt };
  if (input.isSelf) patch.last_self_at = maxIso(chat.last_self_at, input.at);
  let pendingSince = chat.pending_since;
  let state = chat.state;
  if (input.pending) {
    if (pendingSince === "") pendingSince = input.at;
    if (state === "idle") state = "collecting";
  }
  if (pendingSince !== chat.pending_since) patch.pending_since = pendingSince;
  if (state !== chat.state) patch.state = state;
  // 手动请求的领取、重试和等待模型时间均由调度器控制。
  if (pendingSince !== "" && !chat.manual_queued) {
    const due = computeDueAt(lastEventAt, pendingSince, input.quietSec, input.maxWaitSec);
    // 失败退避与模型复查（S4 调度器写入的 due_at）不能被新消息提前，否则 max_wait 已过的会话会在每条新消息上立即重试。
    const holding = (state === "collecting" && chat.attempts > 0) || state === "failed" || state === "waiting_model";
    patch.due_at = holding && chat.due_at !== "" ? maxIso(chat.due_at, due) : due;
  }
  return patch;
}

/** due_at = min(last_event_at + quiet_sec, pending_since + max_wait_sec) */
export function computeDueAt(lastEventAt: string, pendingSince: string, quietSec = DEFAULT_QUIET_SEC, maxWaitSec = DEFAULT_MAX_WAIT_SEC): string {
  const quiet = Date.parse(lastEventAt) + quietSec * 1000;
  const maxWait = Date.parse(pendingSince) + maxWaitSec * 1000;
  return new Date(Math.min(quiet, maxWait)).toISOString();
}

function maxIso(current: string, next: string): string {
  if (current === "") return next;
  return Date.parse(next) > Date.parse(current) ? next : current;
}
