import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Layers, RefreshCw, X } from 'lucide-react';
import { mattersApi } from '../../api/matters.js';
import { tx } from '../../i18n/tx.js';
import { MatterCard } from './MatterCard.jsx';
import { MatterDetailPanel } from './MatterDetailPanel.jsx';
import { countMattersByTab, DRAWER_TABS, filterMatters } from './mattersModel.js';
import './Matters.css';
import './MatterDrawer.css';

export function MatterDrawer({ open, onClose, navigateTo, onDiscussMatter }) {
  const [tab, setTab] = useState('waiting');
  const [matters, setMatters] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(0);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadMatters = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await mattersApi.list({ all: false, limit: 80 });
      setMatters(Array.isArray(data?.matters) ? data.matters : []);
    } catch (err) {
      setError(err?.message || tx('matters.page.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id) => {
    if (!id) { setDetail(null); return; }
    setDetailLoading(true);
    try {
      const data = await mattersApi.get(id);
      setDetail(data?.matter || null);
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadMatters();
  }, [open, loadMatters]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  if (!open) return null;

  const counts = countMattersByTab(matters);
  const visible = filterMatters(matters, { tab });

  const reloadAll = async () => {
    await loadMatters();
    if (selectedId) await loadDetail(selectedId);
  };

  return (
    <aside aria-label={tx('matters.drawer.ariaLabel')} className="matter-drawer">
      <header className="matter-drawer-header">
        <div className="matter-drawer-title">
          <Layers aria-hidden="true" size={14} />
          <span className="ds-mono-label">MATTERS ({counts.all_open})</span>
        </div>
        <div className="matter-drawer-header-actions">
          <button
            aria-label={tx('matters.drawer.refresh')}
            className="matter-icon-btn"
            disabled={loading}
            onClick={reloadAll}
            title={tx('matters.drawer.refresh')}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={14} />
          </button>
          <button
            aria-label={tx('matters.drawer.close')}
            className="matter-icon-btn"
            onClick={onClose}
            title={tx('matters.drawer.close')}
            type="button"
          >
            <X aria-hidden="true" size={14} />
          </button>
        </div>
      </header>

      {selectedId ? (
        <div className="matter-drawer-detail-wrap">
          <MatterDetailPanel
            loading={detailLoading}
            matter={detail}
            navigateTo={navigateTo}
            onBack={() => { setSelectedId(0); setDetail(null); }}
            onDiscuss={(item) => onDiscussMatter?.(item)}
            onReload={reloadAll}
          />
        </div>
      ) : (
        <>
          <div className="matter-tabs" role="tablist">
            {DRAWER_TABS.map((item) => (
              <button
                aria-selected={tab === item.id}
                className={`matter-tab ${tab === item.id ? 'active' : ''}`}
                key={item.id}
                onClick={() => setTab(item.id)}
                role="tab"
                type="button"
              >
                <span>{item.label}</span>
                <span className="ds-mono-label">{counts[item.id] ?? 0}</span>
              </button>
            ))}
          </div>

          <div className="matter-drawer-list">
            {error ? (
              <div className="matter-inline-error" role="alert">{error}</div>
            ) : visible.length === 0 ? (
              <div className="matter-list-empty">
                <span className="ds-mono-label">{loading ? 'LOADING' : 'EMPTY'}</span>
                <span>{loading ? tx('matters.drawer.loading') : tx('matters.drawer.empty')}</span>
              </div>
            ) : (
              visible.map((matter) => (
                <MatterCard
                  compact
                  key={matter.id}
                  matter={matter}
                  onSelect={(item) => setSelectedId(item.id)}
                />
              ))
            )}
          </div>

          <footer className="matter-drawer-footer">
            <button
              className="matter-drawer-all-link"
              onClick={() => navigateTo?.('matters')}
              type="button"
            >
              <span>{tx('matters.drawer.viewAll')}</span>
              <ArrowUpRight aria-hidden="true" size={13} />
            </button>
          </footer>
        </>
      )}
    </aside>
  );
}
