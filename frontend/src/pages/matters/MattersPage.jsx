import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layers, RefreshCw, Search } from 'lucide-react';
import { mattersApi } from '../../api/matters.js';
import { PanelLoader } from '../../components/TurtleLoader';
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
      setError(err?.message || '读取事项失败');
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
      setDetailError(err?.message || '读取事项详情失败');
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

  // 当前列表无选中项时自动选第一条（桌面端）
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

  if (loading && !matters) return <PanelLoader label="正在加载事项…" />;

  return (
    <div className="matters-page animate-fade-in">
      <header className="matters-header">
        <div className="matters-header-left">
          <div className="matters-eyebrow">
            <Layers aria-hidden="true" size={14} />
            <span className="ds-mono-label">MATTERS · {counts.all_open} OPEN</span>
          </div>
          <h1>事项</h1>
        </div>
        <button className="btn btn-secondary btn-sm" disabled={loading} onClick={reloadAll} type="button">
          <RefreshCw aria-hidden="true" size={13} />
          <span>刷新</span>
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
          <span className="ds-mono-label">SCOPE</span>
          <select className="matters-select" onChange={(e) => setScope(e.target.value)} value={scope}>
            <option value="all">全部范围</option>
            <option value="project">工作项目</option>
            <option value="personal">私人 · 无项目</option>
          </select>
        </label>
        <label className="matters-filter-group">
          <span className="ds-mono-label">ORIGIN</span>
          <select className="matters-select" onChange={(e) => setOrigin(e.target.value)} value={origin}>
            <option value="all">全部来源</option>
            {origins.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
        </label>
        <label className="matters-search">
          <Search aria-hidden="true" size={14} />
          <input
            aria-label="搜索事项"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标题、原话、项目或 #编号…"
            type="search"
            value={query}
          />
        </label>
      </div>

      {error ? (
        <div className="matter-inline-error" role="alert">{error}</div>
      ) : null}

      <div className={`matters-split ${mobileDetail ? 'show-detail' : ''}`}>
        <section aria-label="事项列表" className="matters-list-pane">
          {visible.length === 0 ? (
            <div className="matter-list-empty">
              <Layers aria-hidden="true" size={34} />
              <span>当前筛选下没有事项</span>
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

        <section aria-label="事项详情" className="matters-detail-pane">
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
