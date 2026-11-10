import { useCallback, useEffect, useRef } from 'react';

// 一个视图同时只读一页或一份快照。同类请求共用结果，翻页要等刷新产生的新游标。
export function useWorkPageRead() {
  const active = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.controller.abort();
      active.current = null;
    };
  }, []);
  return useCallback(async function run(kind, read) {
    if (!mounted.current) return;
    const pending = active.current;
    if (pending) {
      if (pending.kind === kind) return pending.promise;
      await pending.promise;
      if (!pending.controller.signal.aborted) return run(kind, read);
      return;
    }
    const controller = new AbortController();
    const request = { kind, controller };
    active.current = request;
    request.promise = Promise.resolve().then(() => {
      if (!controller.signal.aborted) return read(controller.signal);
    }).finally(() => {
      if (active.current === request) active.current = null;
    });
    return request.promise;
  }, []);
}
