import type { RunnerDatabase } from "../../db/database.ts";
import { pruneEvents, type PruneReport } from "./prune.ts";

/**
 * 每天低峰自动执行一次 `events prune --apply`，让数据库稳定在一个上限内。
 * 清理后截断 WAL，已转换为增量回收的数据库同步回收空闲页。
 * 有任务在运行时推迟，避免与执行中的 Run 争写锁。`XUANWU_EVENT_PRUNE=off` 关闭。
 */
export const EVENT_PRUNE_HOUR = 4;
const RETRY_WHEN_BUSY_MS = 60 * 60_000;

type ScheduleOptions = {
  hour?: number;
  now?: () => Date;
  prune?: (dbPath: string) => Promise<PruneReport>;
  log?: (entry: Record<string, unknown>) => void;
};

/** 距离下一个本地时间 hour:00 的毫秒数（恰好在整点时返回一整天）。 */
export function msUntilNextHour(now: Date, hour = EVENT_PRUNE_HOUR): number {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

export function hasActiveRuns(database: RunnerDatabase): boolean {
  return Boolean(database.sqlite.query(
    "select 1 from issue_runs where status='in_progress' union all select 1 from issues where status='in_progress' limit 1"
  ).get());
}

/** 执行一次：有运行中的任务就跳过并返回 false。 */
export async function runScheduledEventPrune(database: RunnerDatabase, options: ScheduleOptions = {}): Promise<boolean> {
  const log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));
  if (hasActiveRuns(database)) {
    log({ event: "events.prune_deferred", reason: "active_runs" });
    return false;
  }
  const prune = options.prune ?? ((dbPath) => pruneEvents({ dbPath, apply: true }));
  const report = await prune(database.path);
  log({
    event: "events.prune_completed",
    rules: report.rules.map(({ rule, modified_rows, bytes }) => ({ rule, modified_rows, bytes })),
    orphan_files: report.orphan_files,
    ...(report.reclaim ? { reclaim: report.reclaim } : {})
  });
  return true;
}

export function startDailyEventPrune(
  database: RunnerDatabase,
  options: ScheduleOptions & { env?: Record<string, string | undefined> } = {}
): () => void {
  const env = options.env ?? Bun.env;
  if ((env.XUANWU_EVENT_PRUNE ?? "").trim().toLowerCase() === "off") return () => {};
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(() => { void tick(); }, delay);
    timer.unref?.();
  };
  const tick = async () => {
    try {
      const ran = await runScheduledEventPrune(database, { ...options, log });
      schedule(ran ? msUntilNextHour(now(), options.hour) : RETRY_WHEN_BUSY_MS);
    } catch (error) {
      log({ event: "events.prune_failed", error: error instanceof Error ? error.message.slice(0, 500) : String(error) });
      schedule(msUntilNextHour(now(), options.hour));
    }
  };
  schedule(msUntilNextHour(now(), options.hour));
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
