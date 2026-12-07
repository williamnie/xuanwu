import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layers, RefreshCw, Search } from 'lucide-react';
import { mattersApi } from '../../api/matters.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { tx } from '../../i18n/tx.js';
import { MatterCard } from './MatterCard.jsx';
import { MatterDetailPanel } from './MatterDetailPanel.jsx';
import {
  availableOriginTags,
  countMattersByTab,
  discussMatterPrompt,
  filterMatters,
  MATTER_TABS,
} from './mattersModel.js';
import './Matters.css';

export default function MattersPage({ navigateTo, onDiscussPrompt = null }) {
  const [tab, setTab] = useState('waiting');
  const [scope, setScope] = useState('all');
  const [origin, setOrigin] = useState('all');
  const [query, setQuery] = useState('');
  const [matters, setMatters] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(0);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [mobileDetail, setMobileDetail] = useState(false);

  const loadMatters = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await mattersApi.list({ all: true, limit: 200 });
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
    setDetailError('');
    try {
      const data = await mattersApi.get(id);
      setDetail(data?.matter || null);
    } catch (err) {
      setDetailError(err?.message || tx('matters.page.detailLoadFailed'));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMatters();
  }, [loadMatters]);

  const counts = useMemo(() => countMattersByTab(matters || []), [matters]);
  const origins = useMemo(() => availableOriginTags(matters || []), [matters]);
  const visible = useMemo(
    () => filterMatters(matters || [], { tab, scope, origin, query }),
    [matters, tab, scope, origin, query],
  );

  useEffect(() => {
    if (visible.length === 0) {
      setSelectedId(0);
      setDetail(null);
      return;
    }
    if (!visible.some((item) => item.id === selectedId)) {
      setSelectedId(visible[0].id);
    }
  }, [visible, selectedId]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const reloadAll = async () => {
    await loadMatters();
    if (selectedId) await loadDetail(selectedId);
  };

  const handleDiscuss = (item) => {
    const prompt = discussMatterPrompt(item);
    if (onDiscussPrompt) onDiscussPrompt(prompt);
    else {
      try { sessionStorage.setItem('xuanwu.pending_chat_draft', prompt); } catch { /* ignore */ }
      navigateTo?.('ask-xuanwu');
    }
  };

  if (loading && !matters) return <PanelLoader label={tx('matters.page.loading')} />;

  return (
    <div className="matters-page animate-fade-in">
      <header className="matters-header">
        <div className="matters-header-left">
          <div className="matters-eyebrow">
            <Layers aria-hidden="true" size={14} />
            <span className="ds-mono-label">{tx('matters.page.openCount', { count: counts.all_open ?? 0 })}</span>
          </div>
          <h1>{tx('matters.title')}</h1>
        </div>
        <button className="btn btn-secondary btn-sm" disabled={loading} onClick={reloadAll} type="button">
          <RefreshCw aria-hidden="true" size={13} />
          <span>{tx('matters.page.refresh')}</span>
        </button>
      </header>

      <div className="matter-tabs matters-page-tabs" role="tablist">
        {MATTER_TABS.map((item) => (
          <button
            aria-selected={tab === item.id}
            className={`matter-tab ${tab === item.id ? 'active' : ''}`}
            key={item.id}
            onClick={() => { setTab(item.id); setMobileDetail(false); }}
            role="tab"
            type="button"
          >
            <span>{item.label}</span>
            <span className="ds-mono-label">{counts[item.id] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="matters-filter-bar">
        <label className="matters-filter-group">
          <span className="ds-mono-label">{tx('matters.page.scopeLabel')}</span>
          <select className="matters-select" onChange={(e) => setScope(e.target.value)} value={scope}>
            <option value="all">{tx('matters.page.scopeAll')}</option>
            <option value="project">{tx('matters.page.scopeProject')}</option>
            <option value="personal">{tx('matters.page.scopePersonal')}</option>
          </select>
        </label>
        <label className="matters-filter-group">
          <span className="ds-mono-label">{tx('matters.page.originLabel')}</span>
          <select className="matters-select" onChange={(e) => setOrigin(e.target.value)} value={origin}>
            <option value="all">{tx('matters.page.originAll')}</option>
            {origins.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
        </label>
        <label className="matters-search">
          <Search aria-hidden="true" size={14} />
          <input
            aria-label={tx('matters.page.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx('matters.page.searchPlaceholder')}
            type="search"
            value={query}
          />
        </label>
      </div>

      {error ? (
        <div className="matter-inline-error" role="alert">{error}</div>
      ) : null}

      <div className={`matters-split ${mobileDetail ? 'show-detail' : ''}`}>
        <section aria-label={tx('matters.page.listLabel')} className="matters-list-pane">
          {visible.length === 0 ? (
            <div className="matter-list-empty">
              <Layers aria-hidden="true" size={34} />
              <span>{tx('matters.page.emptyFiltered')}</span>
            </div>
          ) : (
            visible.map((matter) => (
              <MatterCard
                key={matter.id}
                matter={matter}
                onSelect={(item) => { setSelectedId(item.id); setMobileDetail(true); }}
                selected={matter.id === selectedId}
              />
            ))
          )}
        </section>

        <section aria-label={tx('matters.page.detailLabel')} className="matters-detail-pane">
          <MatterDetailPanel
            error={detailError}
            loading={detailLoading}
            matter={detail}
            navigateTo={navigateTo}
            onBack={mobileDetail ? () => setMobileDetail(false) : null}
            onDiscuss={handleDiscuss}
            onReload={reloadAll}
          />
        </section>
      </div>
    </div>
  );
}
