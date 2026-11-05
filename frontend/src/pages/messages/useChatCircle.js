import { useCallback, useEffect, useState } from 'react';
import { tellApi } from '../../api/circle.js';

/** 这个会话的"Pi 认识的"：对方、项目、每条结论的结果。refreshKey 变了重读。 */
export function useChatCircle(chatId, refreshKey) {
  const [circle, setCircle] = useState(null);
  const load = useCallback(() => {
    if (!chatId) return Promise.resolve();
    return tellApi.chat(chatId).then(setCircle).catch(() => setCircle(null));
  }, [chatId]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  return { circle, reload: load };
}
