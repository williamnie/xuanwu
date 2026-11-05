import { useCallback, useEffect, useRef, useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { shouldAutoOpen } from './onboardingModel.js';

// 首次打开由后端的上手进度决定（不再看本机 localStorage）：没完成、没点过"稍后"时自动打开一次；
// 用户离开（去设置绑定、点"稍后"、做完）后本次不再自动弹出，从待我处理的提示条或 #onboarding 回来。
export function useOnboardingGate({ authReady, backendOnline }) {
  const [view, setView] = useState(null);
  const [open, setOpen] = useState(false);
  const autoOpened = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await onboardingApi.get();
      setView(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!authReady || !backendOnline || autoOpened.current) return;
    autoOpened.current = true;
    refresh().then(next => { if (shouldAutoOpen(next)) setOpen(true); });
  }, [authReady, backendOnline, refresh]);

  const close = useCallback(() => {
    setOpen(false);
    void refresh();
  }, [refresh]);

  return { view, open, close, refresh };
}
