import { useEffect, useState } from 'react';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';

// 早报里的"这段时间我新记住的"（docs/design/personal-agent-experience.md 5.2）：回"都对"，或指出哪条不对。
// 在飞书 / Telegram 里回「都对」「记 2 不对」效果相同（pi/contact/memoryReplyCommand.ts）。
// 只列简报里、现在仍待确认的那几条；更早的待确认记忆在 设置 · 高级 · 原始记忆。
export default function BriefMemories({ items = [] }) {
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    piMemoryApi.list({ status: 'pending_review' })
      .then(list => { if (alive) setPending(new Set((Array.isArray(list) ? list : []).map(item => item.id))); })
      .catch(() => { if (alive) setPending(new Set()); });
    return () => { alive = false; };
  }, []);
  // 保留简报里的序号（记 N），与联系我渠道里回复的「记 2 不对」一致。
  const open = pending ? items.map((item, offset) => ({ ...item, index: offset + 1 })).filter(item => pending.has(item.id)) : [];
  const decide = async (targets, accept) => {
    if (busy) return;
    setBusy(true);
    try {
      for (const item of targets) await (accept ? piMemoryApi.confirm(item.id) : piMemoryApi.reject(item.id));
      setPending(current => new Set([...current].filter(id => !targets.some(item => item.id === id))));
      message.success(accept ? '记下了，都按这个来' : '好，这条不算');
    } catch (error) {
      message.error(error.message || '没做成');
    } finally {
      setBusy(false);
    }
  };
  return <BriefMemoriesView busy={busy} items={open} onConfirmAll={() => decide(open, true)} onReject={item => decide([item], false)} />;
}

export function BriefMemoriesView({ busy = false, items, onConfirmAll, onReject }) {
  if (!items.length) return null;
  return (
    <div className="brief-memories">
      <span className="ds-mono-label">这段时间我新记住的</span>
      <ul>
        {items.map(item => (
          <li key={item.id}>
            <span>{item.index ? `记 ${item.index} · ` : ''}{item.about ? `${item.about}：` : ''}{item.content}</span>
            <button className="brief-card-toggle" disabled={busy} onClick={() => onReject(item)} type="button">不对</button>
          </li>
        ))}
      </ul>
      <button className="btn btn-secondary" disabled={busy} onClick={onConfirmAll} type="button">都对</button>
    </div>
  );
}
