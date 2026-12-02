/**
 * TD-1 5.2–5.4：Inbox 会话调度。
 *
 * - 每 5 秒扫 `state='collecting' and due_at<=now`，条件更新领取，防重入；
 * - 全局并发上限默认 2，单会话同时只有一个分拣（领取即独占）；
 * - 启动时把残留的 triaging 改回 collecting；
 * - 失败退避 30s、2min、10min，达到上限（默认第 3 次）进 failed；
 * - failed 不是终态：自动分拣开启时按 FAILED_RETRY_SEC 慢速重试，模型恢复后会话自己接着分拣；
 * - 模型不可用时进 waiting_model，不消耗重试次数，定时复查。
 *
 * 本模块不调用模型：分拣本身由注入的 `triage` 处理器完成（S5 的 triageRunner + triageApply）。
 * 处理器返回 `applied` 时，应已在同一事务里写完结论、事件 inbox_status 与 cursor（TD-1 7.2 第 8 条）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  claimInboxChat, listDueInboxChatIds, listRetryableFailedInboxChatIds, recoverTriagingInboxChats, transitionInboxChat
} from "../../db/repositories/inbox/inboxChatSchedule.ts";
import { getInboxChat, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import {
  countInboxChatEvents, earliestPendingOccurredAt, firstPendingInboxEventId, listInboxChatMessages, maxInboxChatEventId, type InboxMessageRow
} from "../../db/repositories/inbox/inboxEvents.ts";
import type { InboxTriageTrigger } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { computeDueAt } from "./inboxIngest.ts";
import { effectiveQuietWindow, type QuietWindow } from "./quietWindow.ts";

export const INBOX_SCHEDULER_INTERVAL_MS = 5000;
export const DEFAULT_TRIAGE_CONCURRENCY = 2;
/** 第 n 次失败后的等待秒数；超过数组长度时用最后一项。 */
export const TRIAGE_BACKOFF_SEC = [30, 120, 600] as const;
export const DEFAULT_TRIAGE_MAX_ATTEMPTS = 3;
/** 进入 failed 后每次重试前的等待秒数；超过数组长度时用最后一项，一直重试到成功。 */
export const FAILED_RETRY_SEC = [600, 1800] as const;
/** 5.4：单段最多 40 条他人消息，超出时只分拣最近 40 条，更早的交给 apply 标 context 并在结论里注明。 */
export const SEGMENT_MAX_MESSAGES = 40;
/** waiting_model 的复查间隔。 */
export const MODEL_RECHECK_SEC = 60;

export type InboxTriageJob = {
  chat: InboxChatRecord;
  trigger: Exclude<InboxTriageTrigger, "replay">;
  /** 领取时间（虚拟时钟下即虚拟时间） */
  claimedAt: string;
  /** 本次截止：领取时会话内最大事件 id；之后到达的消息留给下一段 */
  cutoffEventId: number;
  /** 段：从第一条被分拣的他人消息到截止点之间的全部消息（含本人与 context 消息，作上下文） */
  events: InboxMessageRow[];
  /** 本段必须被结论覆盖的他人消息，至多 SEGMENT_MAX_MESSAGES 条 */
  pendingEventIds: number[];
  /** 因超过单段上限而不分拣的更早他人消息；apply 应标为 context 并在结论里注明 */
  truncatedEventIds: number[];
};

export type InboxTriageOutcome =
  | { status: "applied" }
  | { status: "model_unavailable"; reason?: string }
  | { status: "failed"; error: string };

export type InboxTriageHandler = (job: InboxTriageJob, signal: AbortSignal) => Promise<InboxTriageOutcome>;

export type InboxSchedulerOptions = {
  triage: InboxTriageHandler;
  /** 时钟；回放和测试注入虚拟时钟 */
  now?: () => Date;
  concurrency?: number;
  maxAttempts?: number;
  backoffSec?: readonly number[];
  quietSec?: number;
  maxWaitSec?: number;
  segmentMaxMessages?: number;
  /** 领取前检查是否有可用模型；返回 false 时到期会话进 waiting_model，不消耗重试次数 */
  modelAvailable?: () => boolean;
  /** 关闭自动分拣时，仅领取持久化的手动请求。回放默认启用自动领取。 */
  autoEnabled?: () => boolean;
  onChatChanged?: (chatId: number) => void;
  onError?: (error: unknown) => void;
};

export type InboxScheduler = {
  /** 启动修复：残留 triaging → collecting */
  recover(): number;
  /** 扫描一次并领取到期会话，返回本次启动的分拣数；分拣异步进行 */
  tick(): number;
  /** 等待所有进行中的分拣结束（测试与回放用） */
  idle(): Promise<void>;
  /** 进行中的分拣数 */
  active(): number;
  /** 启动修复后每 INBOX_SCHEDULER_INTERVAL_MS 扫一次；返回停止函数 */
  start(intervalMs?: number): () => void;
  stop(): void;
};

export function createInboxScheduler(db: RunnerDatabase, options: InboxSchedulerOptions): InboxScheduler {
  const clock = options.now ?? (() => new Date());
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_TRIAGE_CONCURRENCY));
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_TRIAGE_MAX_ATTEMPTS));
  const backoff = options.backoffSec?.length ? options.backoffSec : TRIAGE_BACKOFF_SEC;
  const segmentMax = Math.max(1, Math.floor(options.segmentMaxMessages ?? SEGMENT_MAX_MESSAGES));
  const report = options.onError ?? ((error: unknown) => console.warn("[inbox] scheduler error:", error instanceof Error ? error.message : error));
  const running = new Map<number, Promise<void>>();
  let controller = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;

  const notify = (id: number) => {
    try { options.onChatChanged?.(id); } catch (error) { report(error); }
  };

  const tick = (): number => {
    if (controller.signal.aborted) return 0;
    const now = clock();
    const iso = now.toISOString();
    const free = concurrency - running.size;
    if (free <= 0) return 0;
    const manualOnly = options.autoEnabled ? !options.autoEnabled() : false;
    let collecting = listDueInboxChatIds(db, "collecting", iso, free, manualOnly);
    const waiting = listDueInboxChatIds(db, "waiting_model", iso, free, manualOnly);
    // failed 只用剩下的名额，不挤占正常会话。
    const retrying = manualOnly ? [] : listRetryableFailedInboxChatIds(db, iso, free - collecting.length - waiting.length);
    if (!collecting.length && !waiting.length && !retrying.length) return 0;
    if (options.modelAvailable && !safeAvailable(options.modelAvailable, report)) {
      const due = addSeconds(now, MODEL_RECHECK_SEC);
      for (const id of collecting) {
        if (transitionInboxChat(db, id, "collecting", { state: "waiting_model", due_at: due, last_error: "no model available" }, now)) notify(id);
      }
      for (const id of waiting) {
        transitionInboxChat(db, id, "waiting_model", { state: "waiting_model", due_at: due }, now);
      }
      return 0;
    }
    if (waiting.length || retrying.length) {
      for (const id of waiting) {
        if (transitionInboxChat(db, id, "waiting_model", { state: "collecting", due_at: iso }, now)) notify(id);
      }
      // attempts 保留：再失败直接回到 failed，不重走快速退避。
      for (const id of retrying) {
        if (transitionInboxChat(db, id, "failed", { state: "collecting", due_at: iso }, now)) notify(id);
      }
      collecting = listDueInboxChatIds(db, "collecting", iso, free, manualOnly);
    }
    let launched = 0;
    for (const id of collecting) {
      const chat = claimInboxChat(db, id, now);
      if (!chat) continue;
      launched++;
      notify(id);
      const work = runClaimed(chat, now).catch(report).finally(() => {
        running.delete(id);
        notify(id);
      });
      running.set(id, work);
    }
    return launched;
  };

  const runClaimed = async (chat: InboxChatRecord, claimedAt: Date): Promise<void> => {
    const signal = controller.signal;
    let outcome: InboxTriageOutcome;
    try {
      const job = buildTriageJob(db, chat, claimedAt, { ...options, segmentMax });
      outcome = job.pendingEventIds.length ? await options.triage(job, signal) : { status: "applied" };
    } catch (error) {
      if (signal.aborted) {
        // 停机打断不算失败：放回 collecting，不消耗重试次数。
        transitionInboxChat(db, chat.id, "triaging", { state: "collecting", due_at: clock().toISOString() }, clock());
        return;
      }
      outcome = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    const now = clock();
    if (outcome.status === "applied") finishApplied(db, chat.id, now, options);
    else if (outcome.status === "model_unavailable") {
      transitionInboxChat(db, chat.id, "triaging", {
        state: "waiting_model", due_at: addSeconds(now, MODEL_RECHECK_SEC), last_error: outcome.reason ?? "model unavailable"
      }, now);
    } else finishFailed(db, chat.id, now, outcome.error, maxAttempts, backoff);
  };

  return {
    recover: () => recoverTriagingInboxChats(db, clock()),
    tick,
    idle: async () => { while (running.size > 0) await Promise.allSettled([...running.values()]); },
    active: () => running.size,
    start(intervalMs = INBOX_SCHEDULER_INTERVAL_MS) {
      if (controller.signal.aborted) controller = new AbortController();
      if (timer) return () => this.stop();
      try { this.recover(); } catch (error) { report(error); }
      timer = setInterval(() => { try { tick(); } catch (error) { report(error); } }, intervalMs);
      return () => this.stop();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      controller.abort(new Error("inbox scheduler stopped"));
    }
  };
}

/**
 * 组装一次分拣的段（5.3 / 5.4）。截止点取领取时会话内最大事件 id；
 * 他人消息超过上限时保留最近的，段从第一条保留的他人消息开始，之间的本人 / context 消息都作为段内上下文。
 */
export function buildTriageJob(
  db: RunnerDatabase, chat: InboxChatRecord, claimedAt: Date,
  options: { quietSec?: number; maxWaitSec?: number; segmentMax?: number } = {}
): InboxTriageJob {
  const { quietSec, maxWaitSec } = effectiveQuietWindow(db, chat, options);
  const cutoff = maxInboxChatEventId(db, chat.id);
  const firstPending = firstPendingInboxEventId(db, chat.id);
  const window = firstPending > 0 ? listInboxChatMessages(db, chat.id, { afterId: firstPending - 1, uptoId: cutoff }) : [];
  const pending = window.filter((event) => event.inbox_status === "pending" && !event.is_self);
  const max = options.segmentMax ?? SEGMENT_MAX_MESSAGES;
  const kept = pending.slice(-max);
  const truncated = pending.slice(0, pending.length - kept.length);
  const firstId = kept[0]?.id ?? cutoff + 1;
  return {
    chat,
    trigger: triageTrigger(chat, claimedAt, quietSec, maxWaitSec),
    claimedAt: claimedAt.toISOString(),
    cutoffEventId: cutoff,
    events: window.filter((event) => event.id >= firstId),
    pendingEventIds: kept.map((event) => event.id),
    truncatedEventIds: truncated.map((event) => event.id)
  };
}

/** 静默窗已到为 quiet_window；只有 max_wait 到了为 max_wait；都没到（手动把 due_at 提前）为 manual。 */
export function triageTrigger(chat: InboxChatRecord, now: Date, quietSec: number, maxWaitSec: number): InboxTriageJob["trigger"] {
  if (chat.manual_queued) return "manual";
  const nowMs = now.getTime();
  if (chat.last_event_at !== "" && Date.parse(chat.last_event_at) + quietSec * 1000 <= nowMs) return "quiet_window";
  if (chat.pending_since !== "" && Date.parse(chat.pending_since) + maxWaitSec * 1000 <= nowMs) return "max_wait";
  return "manual";
}

/** 分拣完成：仍有 pending（分拣期间新到的消息）则回到 collecting 并重算 due_at，否则 idle。 */
function finishApplied(db: RunnerDatabase, chatId: number, now: Date, options: Partial<QuietWindow>): void {
  db.transaction(() => {
    const chat = getInboxChat(db, chatId);
    if (!chat || chat.state !== "triaging") return;
    if (countInboxChatEvents(db, chatId, "pending") === 0) {
      transitionInboxChat(db, chatId, "triaging", { state: "idle", manual_queued: false, due_at: "", pending_since: "", attempts: 0, last_error: "" }, now);
      return;
    }
    const { quietSec, maxWaitSec } = effectiveQuietWindow(db, chat, options);
    const pendingSince = clampIso(earliestPendingOccurredAt(db, chatId), now);
    const lastEventAt = chat.last_event_at === "" ? pendingSince : chat.last_event_at;
    transitionInboxChat(db, chatId, "triaging", {
      state: "collecting", manual_queued: false, pending_since: pendingSince, attempts: 0, last_error: "",
      due_at: computeDueAt(lastEventAt, pendingSince, quietSec, maxWaitSec)
    }, now);
  }).immediate();
}

function finishFailed(
  db: RunnerDatabase, chatId: number, now: Date, error: string, maxAttempts: number, backoff: readonly number[]
): void {
  db.transaction(() => {
    const chat = getInboxChat(db, chatId);
    if (!chat || chat.state !== "triaging") return;
    const attempts = chat.attempts + 1;
    if (attempts >= maxAttempts) {
      const retry = FAILED_RETRY_SEC[Math.min(attempts - maxAttempts, FAILED_RETRY_SEC.length - 1)]!;
      transitionInboxChat(db, chatId, "triaging", {
        state: "failed", manual_queued: false, attempts, last_error: error, due_at: addSeconds(now, retry)
      }, now);
      return;
    }
    const wait = backoff[Math.min(attempts, backoff.length) - 1] ?? backoff[backoff.length - 1] ?? 30;
    transitionInboxChat(db, chatId, "triaging", { state: "collecting", attempts, last_error: error, due_at: addSeconds(now, wait) }, now);
  }).immediate();
}

function safeAvailable(check: () => boolean, report: (error: unknown) => void): boolean {
  try { return check(); } catch (error) { report(error); return false; }
}

function addSeconds(now: Date, seconds: number): string {
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

export function clampIso(value: string, now: Date): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return now.toISOString();
  return new Date(Math.min(parsed, now.getTime())).toISOString();
}
