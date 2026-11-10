import { useCallback, useEffect, useRef, useState } from 'react';

const INTERVAL_MS = 10_000;
const MIN_SPIN_MS = 550;

// 进入页面由列表自己首读。回到前台时补一次，并重新计算十秒周期。
export function useVisibleListRefresh(refresh, enabled = true) {
  const latestRefresh = useRef(refresh);
  useEffect(() => { latestRefresh.current = refresh; }, [refresh]);

  useEffect(() => {
    if (!enabled) return;
    let timer;
    const tick = () => { if (!document.hidden) void latestRefresh.current(); };
    const onVisibility = () => {
      window.clearInterval(timer);
      if (!document.hidden) {
        tick();
        timer = window.setInterval(tick, INTERVAL_MS);
      }
    };
    if (!document.hidden) timer = window.setInterval(tick, INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled]);
}

// 快速响应也能看见图标转动；较慢或重叠的读取都结束后再停。
export function useRefreshFeedback() {
  const [spinning, setSpinning] = useState(false);
  const pending = useRef(new Set());
  const stopTimer = useRef();
  const spinUntil = useRef(0);
  useEffect(() => {
    const requests = pending.current;
    return () => {
      requests.clear();
      window.clearTimeout(stopTimer.current);
    };
  }, []);

  const beginRefresh = useCallback(() => {
    const ticket = Symbol();
    pending.current.add(ticket);
    window.clearTimeout(stopTimer.current);
    spinUntil.current = performance.now() + MIN_SPIN_MS;
    setSpinning(true);
    return () => {
      if (!pending.current.delete(ticket) || pending.current.size) return;
      const remaining = spinUntil.current - performance.now();
      if (remaining > 0) stopTimer.current = window.setTimeout(() => setSpinning(false), remaining);
      else setSpinning(false);
    };
  }, []);

  return { spinning, beginRefresh };
}
