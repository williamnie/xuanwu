import type { AppEvent, EventBus } from "../events/bus.ts";
import type { AppFeedPage } from "./appContract.ts";

/**
 * listener 收到的一次通知。
 * - changed：信息流可能有变化（feed 订阅）或总线上有任意事件（all 订阅）。
 * - heartbeat：到了这个订阅的心跳时刻。心跳只用来写保活帧、复核设备令牌，不应强制重新投影。
 */
export type FeedNotice = { changed: boolean; heartbeat: boolean };
export type FeedListener = (readPage: () => AppFeedPage, notice: FeedNotice) => void;
export type FeedSubscription = { heartbeatMs?: 2000 | 5000; events?: "feed" | "all" };

const REFRESH_WINDOW_MS = 500;
/** 总线之外的变化（时间到期的稍后、其它进程直接写库）靠这个兜底周期补上。 */
export const FEED_MAX_AGE_MS = 15_000;
/** 投影耗时的倍数：两次投影之间至少隔这么久，把信息流占用主线程的比例压在 1/(1+N) 以下。 */
const COST_GAP_FACTOR = 4;

/**
 * 高频流式事件（Run 日志、agent / Pi 的增量输出）不会改变信息流卡片，只有 Run 视图关心。
 * 审批请求例外：它会新增「要你定」卡片，需要立即推给手机。
 */
export function eventAffectsFeed(event: AppEvent): boolean {
  if (event.type === "issue.log" || event.type === "pi.conversation.event") return false;
  if (event.type === "agent.event" || event.type === "codex.event" || event.type === "claude.event") {
    return (event.method ?? "").startsWith("approval/");
  }
  return true;
}

/**
 * 手机信息流的唯一读取入口。投影结果在下一次相关变化前一直复用；
 * 相关变化按窗口合并，并按上一次投影的耗时自适应拉开间隔，避免把 Core 主线程占满。
 */
export function createAppFeedUpdates(
  bus: EventBus,
  project: () => AppFeedPage,
  clock: () => number = () => performance.now(),
) {
  const listeners = new Map<FeedListener, { heartbeatTicks: number; events: "feed" | "all" }>();
  let cached: { page: AppFeedPage; at: number } | undefined;
  let stale = true;
  let lastCostMs = 0;
  let feedPending = false;
  let anyPending = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let tick = 0;
  // 始终观察总线（只置标记，开销可忽略），这样没有订阅时缓存也能正确失效。
  bus.observe((event) => {
    anyPending = true;
    if (eventAffectsFeed(event)) { stale = true; feedPending = true; }
  });

  function expired(): boolean {
    return !cached || clock() - cached.at >= FEED_MAX_AGE_MS;
  }

  function projectNow(): AppFeedPage {
    const startedAt = clock();
    const page = project();
    const finishedAt = clock();
    lastCostMs = finishedAt - startedAt;
    cached = { page, at: finishedAt };
    stale = false;
    return page;
  }

  /** 最新的信息流：有未消化的变化或缓存过期时重新投影，否则直接复用。 */
  function readPage(): AppFeedPage {
    return stale || expired() ? projectNow() : cached!.page;
  }

  /** 客户端主动拉取（首屏、重连）总是重新投影：覆盖只随时间变化、没有总线事件的卡片，并刷新共享缓存。 */
  function readFreshPage(): AppFeedPage {
    return projectNow();
  }

  /** 只需要「投影登记过 Run 访问」的调用方（Run 视图）用这个：未过期的缓存即使有新变化也复用。 */
  function readCachedPage(): AppFeedPage {
    return expired() ? projectNow() : cached!.page;
  }

  function throttled(): boolean {
    if (!cached) return false;
    return clock() - cached.at < Math.max(REFRESH_WINDOW_MS, lastCostMs * COST_GAP_FACTOR);
  }

  function flush() {
    tick++;
    if (expired()) feedPending = true;
    // 距上次投影太近时把信息流变化留到下个窗口；Run 视图的事件不受影响。
    const feedChanged = feedPending && !throttled();
    if (feedChanged) feedPending = false;
    const anyChanged = anyPending || feedChanged;
    anyPending = false;
    for (const [listener, options] of listeners) {
      const changed = options.events === "all" ? anyChanged : feedChanged;
      const heartbeat = tick % options.heartbeatTicks === 0;
      if (!changed && !heartbeat) continue;
      try {
        listener(options.events === "all" ? readCachedPage : readPage, { changed, heartbeat });
      } catch {
        // 单个订阅出错不能影响其它订阅；订阅方自行关闭自己的连接。
      }
    }
  }

  function subscribe(listener: FeedListener, options: FeedSubscription = {}): () => void {
    listeners.set(listener, {
      heartbeatTicks: (options.heartbeatMs ?? 5000) / REFRESH_WINDOW_MS,
      events: options.events ?? "feed",
    });
    if (!timer) {
      tick = 0;
      feedPending = false;
      anyPending = false;
      timer = setInterval(flush, REFRESH_WINDOW_MS);
      timer.unref?.();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  }

  return { readPage, readFreshPage, readCachedPage, subscribe };
}

export type AppFeedUpdates = ReturnType<typeof createAppFeedUpdates>;
