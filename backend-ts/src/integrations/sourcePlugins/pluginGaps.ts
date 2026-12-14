/**
 * TD-2 7.4 断档区间与 `catch_up = history` 补拉。
 *
 * 断档：stream 进程退出（崩溃、停止、熔断）即开一个区间 `{start, end: ""}`，下一次起进程时补上 end。
 * 宿主自己异常退出时来不及记，启动时若上次持久化的健康仍是"在运行"，以那次快照时间为断开时间。
 * 区间存 `source_plugins.gap_json`：
 * - `history`：补拉成功后删除；失败保留并累计次数，达到上限后标 abandoned（只作提示，不再重试）。
 * - `none`：只记，供 Inbox 页面提示"某段时间可能漏收"（最多保留 MAX_GAPS 条）。
 * - `cursor`：插件自己续传，宿主不记。
 *
 * 补拉：对最近 7 天有消息的会话（按 chat_key 合并，最近优先，上限 50 个）逐个调 history，
 * 窗口为 `[断开 - slack, 恢复 + slack]`（恢复时刻之后还没跑到的部分截到补拉时刻）。
 * 区间内的他人消息按档位标 pending、进入分拣；本人消息与区间外的旧消息只当上下文。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { inboxChatType } from "../../db/repositories/inbox/inboxTypes.ts";
import type { HistoryRequest, HistoryResult } from "./pluginActions.ts";
import { HISTORY_LIMIT_MAX } from "./pluginActions.ts";

export type PluginGap = { start: string; end: string; attempts?: number; abandoned?: boolean; error?: string };

export const MAX_GAPS = 50;
export const CATCH_UP_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
export const CATCH_UP_MAX_CHATS = 50;
export const CATCH_UP_SLACK_MS = 60_000;
export const CATCH_UP_MAX_ATTEMPTS = 3;

export type CatchUpOptions = { lookbackMs: number; maxChats: number; slackMs: number; maxAttempts: number };
export const DEFAULT_CATCH_UP: CatchUpOptions = {
  lookbackMs: CATCH_UP_LOOKBACK_MS, maxChats: CATCH_UP_MAX_CHATS, slackMs: CATCH_UP_SLACK_MS, maxAttempts: CATCH_UP_MAX_ATTEMPTS
};

export function parseGaps(value: unknown[]): PluginGap[] {
  const gaps: PluginGap[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const gap = item as Record<string, unknown>;
    if (typeof gap.start !== "string" || Number.isNaN(Date.parse(gap.start))) continue;
    const end = typeof gap.end === "string" && !Number.isNaN(Date.parse(gap.end)) ? gap.end : "";
    gaps.push({
      start: gap.start, end,
      ...(typeof gap.attempts === "number" ? { attempts: gap.attempts } : {}),
      ...(gap.abandoned === true ? { abandoned: true } : {}),
      ...(typeof gap.error === "string" && gap.error ? { error: gap.error } : {})
    });
  }
  return gaps;
}

/** 开一个断档；已有未闭合的区间时不动（断开时间以最早那次为准）。同时自动淘汰超过 7 天的已放弃历史断档。 */
export function openGap(gaps: PluginGap[], at: string): PluginGap[] {
  const pruned = pruneStaleAbandonedGaps(gaps, Date.parse(at));
  if (pruned.some((gap) => gap.end === "")) return pruned;
  return [...pruned, { start: at, end: "" }].slice(-MAX_GAPS);
}

/** 清理超过回看期（默认 7 天）的 abandoned 历史断档，避免陈年无权限群断档无限堆积并反复在早报刷告警。 */
export function pruneStaleAbandonedGaps(gaps: PluginGap[], nowMs = Date.now(), maxAgeMs = CATCH_UP_LOOKBACK_MS): PluginGap[] {
  if (!Number.isFinite(nowMs)) return gaps;
  const cutoff = nowMs - maxAgeMs;
  const kept = gaps.filter((gap) => {
    if (!gap.abandoned) return true;
    const endMs = Date.parse(gap.end || gap.start);
    return !Number.isFinite(endMs) || endMs >= cutoff;
  });
  // 没有可淘汰的就原样返回，调用方据此判断没有变化。
  return kept.length === gaps.length ? gaps : kept;
}

/** 闭合未闭合的断档；返回是否有区间被闭合。 */
export function closeGap(gaps: PluginGap[], at: string): { gaps: PluginGap[]; closed: boolean } {
  let closed = false;
  const next = gaps.map((gap) => {
    if (gap.end !== "") return gap;
    closed = true;
    return { ...gap, end: Date.parse(at) < Date.parse(gap.start) ? gap.start : at };
  });
  return { gaps: next, closed };
}

/** 待补拉的区间：已闭合、未放弃。 */
export function pendingGaps(gaps: PluginGap[]): PluginGap[] {
  return gaps.filter((gap) => gap.end !== "" && !gap.abandoned);
}

export type CatchUpChat = { id: number; chat_key: string; chat_type: string; label: string; reply_target: Record<string, unknown> | null };

/** 最近 lookback 内有消息的会话，按 chat_key 合并（同一会话的不同话题只拉一次），最近优先。 */
export function recentChatsForCatchUp(
  db: RunnerDatabase, source: string, now: number, options: Pick<CatchUpOptions, "lookbackMs" | "maxChats"> = DEFAULT_CATCH_UP
): CatchUpChat[] {
  const since = new Date(now - options.lookbackMs).toISOString();
  return db.sqlite.query<{ id: number; chat_key: string; chat_type: string; label: string; reply_target_json: string }, [string, string, number]>(
    `select id, chat_key, chat_type, label, reply_target_json from inbox_chats c
     where source=? and last_event_at>=? and id=(
       select id from inbox_chats d where d.source=c.source and d.chat_key=c.chat_key order by d.last_event_at desc, d.id desc limit 1)
     order by last_event_at desc, id desc limit ?`
  ).all(source, since, options.maxChats).map((row) => ({
    id: row.id, chat_key: row.chat_key, chat_type: row.chat_type, label: row.label, reply_target: objectOrNull(row.reply_target_json)
  }));
}

export type CatchUpReport = { gaps: number; chats: number; calls: number; failures: number; stored: number; pending: number; errors: string[]; results?: { chat_id: number; result: HistoryResult }[] };

/** 一个区间的补拉结果：error 为空表示全部会话都成功。 */
export type GapOutcome = { gap: PluginGap; error: string };

/**
 * 对每个待补拉区间、每个最近会话调一次 history。`history` 由调用方提供（Supervisor 负责起进程、记健康）。
 * 补拉期间区间列表可能又变了（进程再次断开），所以只返回每个区间的结果，由 applyGapOutcomes 合并回最新列表。
 */
export async function catchUpGaps(input: {
  db: RunnerDatabase;
  source: string;
  gaps: PluginGap[];
  now: () => number;
  history: (request: HistoryRequest, window: { start: string; end: string }) => Promise<HistoryResult>;
  options?: Partial<CatchUpOptions>;
  requiredChatId?: number;
}): Promise<{ outcomes: GapOutcome[]; report: CatchUpReport }> {
  const options = { ...DEFAULT_CATCH_UP, ...input.options };
  const report: CatchUpReport = { gaps: 0, chats: 0, calls: 0, failures: 0, stored: 0, pending: 0, errors: [] };
  const todo = input.requiredChatId === undefined ? pendingGaps(input.gaps) : input.gaps.filter(gap => gap.end);
  if (todo.length === 0) return { outcomes: [], report };
  const chats = recentChatsForCatchUp(input.db, input.source, input.now(), options);
  report.gaps = todo.length;
  report.chats = chats.length;
  const outcomes: GapOutcome[] = [];
  for (const gap of todo) {
    // 停用很久后再启用：窗口不早于回看期（与"最近 7 天有消息的会话"同一口径），避免把很久以前的消息送去分拣。
    const start = new Date(Math.max(Date.parse(gap.start) - options.slackMs, input.now() - options.lookbackMs)).toISOString();
    const end = new Date(Math.min(Date.parse(gap.end) + options.slackMs, input.now())).toISOString();
    if (input.requiredChatId !== undefined && (!chats.some(chat => chat.id === input.requiredChatId) ||
        Date.parse(gap.start) < input.now() - options.lookbackMs || Date.parse(gap.end) > input.now())) {
      const error = "target chat or gap outside catch-up window";
      report.failures++;
      report.errors.push(error);
      outcomes.push({ gap, error });
      continue;
    }
    if (Date.parse(start) >= Date.parse(end)) {
      if (input.requiredChatId !== undefined) {
        const error = "empty catch-up window";
        report.failures++;
        report.errors.push(error);
        outcomes.push({ gap, error });
        continue;
      }
      outcomes.push({ gap, error: "" }); // 整段早于回看期，没有可补的
      continue;
    }
    let error = "";
    for (const chat of chats) {
      report.calls += 1;
      const result = await input.history({
        chat: { key: chat.chat_key, type: inboxChatType(chat.chat_type), label: chat.label },
        ...(input.requiredChatId !== undefined ? { require_complete: true } : {}),
        reply_target: chat.reply_target, start, end, limit: HISTORY_LIMIT_MAX
      }, { start, end });
      if (input.requiredChatId !== undefined) (report.results ??= []).push({ chat_id: chat.id, result });
      report.stored += result.stored;
      report.pending += result.pending;
      if (!result.ok) {
        report.failures += 1;
        error = `${chat.chat_key}: ${result.error}`;
        report.errors.push(error);
      }
    }
    outcomes.push({ gap, error });
  }
  return { outcomes, report };
}

/** 成功的区间删除；失败的累计次数，达到上限标 abandoned。按 (start, end) 匹配。 */
export function applyGapOutcomes(current: PluginGap[], outcomes: GapOutcome[], maxAttempts = CATCH_UP_MAX_ATTEMPTS, nowMs = Date.now()): PluginGap[] {
  const key = (gap: PluginGap) => `${gap.start}|${gap.end}`;
  const byKey = new Map(outcomes.map((outcome) => [key(outcome.gap), outcome.error]));
  const updated = current.flatMap((gap) => {
    const error = byKey.get(key(gap));
    if (error === undefined) return [gap];
    if (error === "") return [];
    const attempts = (gap.attempts ?? 0) + 1;
    return [{ ...gap, attempts, error: error.slice(0, 500), ...(attempts >= maxAttempts ? { abandoned: true } : {}) }];
  });
  return pruneStaleAbandonedGaps(updated, nowMs);
}

function objectOrNull(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0 ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
