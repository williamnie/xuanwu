import { useState } from 'react';
import { History } from 'lucide-react';
import { soulApi } from '../../api/soul.js';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

// 历史版本：首次展开才读取；回滚产生新版本。有未保存草稿时禁用回滚，避免草稿被悄悄覆盖。
export default function SoulHistory({ currentRevision, disabled, onRevert }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [openRevision, setOpenRevision] = useState(0);

  const loadOnOpen = async (event) => {
    if (!event.currentTarget.open || items) return;
    try {
      setItems((await soulApi.history())?.items || []);
      setError('');
    } catch (loadError) {
      setError(loadError.message || tx('s.soul.SoulHistory.1'));
    }
  };

  return (
    <details className="settings-more-disclosure soul-history" onToggle={loadOnOpen}>
      <summary><span><strong><History size={14} /> {tx('s.soul.SoulHistory.2')}</strong><small>{tx('s.soul.SoulHistory.3')}</small></span></summary>
      {error ? <p className="settings-inline-error" role="alert">{error}</p> : null}
      {items === null && !error ? <p className="soul-empty">{tx('s.soul.SoulHistory.4')}</p> : null}
      {items?.length === 0 ? <p className="soul-empty">{tx('s.soul.SoulHistory.5')}</p> : null}
      {items?.length ? (
        <ol className="soul-history__list">
          {items.map(item => (
            <li key={item.revision}>
              <div className="soul-history__row">
                <span className="ds-mono-label">REV {item.revision}</span>
                <time dateTime={item.updated_at}>{formatTime(item.updated_at)}</time>
                <span className="soul-history__actor">{item.updated_by || '—'}</span>
                <button className="btn btn-secondary btn-sm" onClick={() => setOpenRevision(openRevision === item.revision ? 0 : item.revision)} type="button">
                  {openRevision === item.revision ? tx('s.soul.SoulHistory.6') : tx('s.soul.SoulHistory.7')}
                </button>
                <button className="btn btn-secondary btn-sm" disabled={disabled || item.revision === currentRevision} onClick={() => onRevert(item.revision)} type="button">
                  {item.revision === currentRevision ? tx('s.soul.SoulHistory.8') : tx('s.soul.SoulHistory.9')}
                </button>
              </div>
              {openRevision === item.revision ? <pre className="soul-preview soul-preview--compact">{item.content}</pre> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {disabled && items?.length ? <p className="soul-empty">{tx('s.soul.SoulHistory.10')}</p> : null}
    </details>
  );
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}
