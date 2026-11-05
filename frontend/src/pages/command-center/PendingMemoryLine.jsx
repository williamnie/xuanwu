import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { MEMORY_FILTER_INTENT, setNavigationIntent } from '../navigationIntent.js';

// TD-5 第 3 节：待确认记忆只给一行计数，链接到记忆页的"待确认"筛选；不在首页逐条展示。
export default function PendingMemoryLine({ navigateTo }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    piMemoryApi.list({ status: 'pending_review' })
      .then(items => { if (alive) setCount(Array.isArray(items) ? items.length : 0); })
      .catch(() => { if (alive) setCount(0); });
    return () => { alive = false; };
  }, []);
  return <PendingMemoryLineView count={count} onOpen={() => {
    setNavigationIntent(MEMORY_FILTER_INTENT, { status: 'pending_review' });
    navigateTo?.('assistant', null, '', '', { settingsSection: 'memory' });
  }} />;
}

export function PendingMemoryLineView({ count, onOpen }) {
  if (!count) return null;
  return (
    <div className="pending-memory-slot">
      <button className="task-requests-more" onClick={onOpen} type="button">待确认记忆 {count} 条 <ArrowRight size={13} /></button>
    </div>
  );
}
