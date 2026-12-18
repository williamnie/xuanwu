import { useCallback, useEffect, useRef, useState } from 'react';

const INSTALL_POLL_MS = 2000;

/**
 * 一键安装的进度：点了才装，后台运行，每 2s 取一次；装好后回调一次 onInstalled。
 * start / read 返回同一种安装视图（state: running | succeeded | failed），来源插件与 herdr 共用。
 */
export function useToolInstall({ start, read, onInstalled }) {
  const [install, setInstall] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef({ start, read, onInstalled });
  useEffect(() => { latest.current = { start, read, onInstalled }; });

  useEffect(() => {
    if (install?.state !== 'running') return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      // 取进度失败就保持原状，下一轮再取。
      const next = await latest.current.read(install.bin).catch(() => null);
      if (cancelled) return;
      setInstall(next ? { ...next } : { ...install });
      if (next?.state === 'succeeded') latest.current.onInstalled?.(next);
    }, INSTALL_POLL_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [install]);

  const run = useCallback(async bin => {
    setBusy(true);
    setError('');
    try {
      setInstall(await latest.current.start(bin));
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }, []);
  return { install, installing: busy || install?.state === 'running', installError: error, run, setInstall };
}
