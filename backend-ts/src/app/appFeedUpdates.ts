import type { EventBus } from "../events/bus.ts";
import type { AppFeedPage } from "./appContract.ts";

type FeedListener = (readPage: () => AppFeedPage, heartbeat: boolean) => void;
const REFRESH_WINDOW_MS = 500;

/** 日志只标记信息流有变化。每个窗口里的推送和 SSE 连接共用同一次数据库读取。 */
export function createAppFeedUpdates(bus: EventBus, readPage: () => AppFeedPage) {
  const listeners = new Map<FeedListener, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let unobserve: (() => void) | undefined;
  let dirty = false;
  let tick = 0;

  function flush() {
    const changed = dirty;
    dirty = false;
    tick++;
    let page: AppFeedPage | undefined;
    const readBatch = () => page ??= readPage();
    for (const [listener, heartbeatTicks] of listeners) {
      const heartbeat = tick % heartbeatTicks === 0;
      if (changed || heartbeat) listener(readBatch, heartbeat);
    }
  }

  function subscribe(listener: FeedListener, heartbeatMs: 2000 | 5000 = 5000): () => void {
    listeners.set(listener, heartbeatMs / REFRESH_WINDOW_MS);
    if (!timer) {
      tick = 0;
      unobserve = bus.observe(() => { dirty = true; });
      timer = setInterval(flush, REFRESH_WINDOW_MS);
      timer.unref();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        clearInterval(timer);
        timer = undefined;
        unobserve?.();
        dirty = false;
      }
    };
  }

  return { readPage, subscribe };
}

export type AppFeedUpdates = ReturnType<typeof createAppFeedUpdates>;
