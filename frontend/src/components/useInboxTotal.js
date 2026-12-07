import { useEffect, useState } from 'react';
import { commandCenterApi } from '../api/commandCenter.js';
import { eventsApi } from '../api/events.js';
import { isInboxRefreshEvent } from '../pages/command-center/inboxController.js';

const REFRESH_MS = 60_000;
const EVENT_DEBOUNCE_MS = 800;

// 侧栏「待我处理」角标：只读要你拍板的总数（limit=1），和首页列表共用同一组刷新事件。
export function useInboxTotal() {
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let disposed = false;
    let controller = null;
    let timer = 0;
    const load = async () => {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      try {
        const page = await commandCenterApi.getInbox({ limit: 1 }, { signal: current.signal });
        if (!disposed && Number.isInteger(page?.total)) setTotal(page.total);
      } catch {
        // 角标是次要信息：读失败保留上次的数。
      }
    };
    void load();
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || !isInboxRefreshEvent(event)) return;
      timer = window.setTimeout(() => { timer = 0; void load(); }, EVENT_DEBOUNCE_MS);
    });
    const interval = window.setInterval(load, REFRESH_MS);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      unsubscribe();
    };
  }, []);
  return total;
}
