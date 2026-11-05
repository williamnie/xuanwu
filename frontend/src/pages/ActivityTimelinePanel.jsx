import { assistantApi } from '../api/assistant.js';
import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Link2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { PanelLoader } from '../components/TurtleLoader';
import { message } from '../store/toastStore';
import { useI18n } from '../i18n/context.js';
import {
  ACTIVITY_ID_FILTER_KEYS,
  DEFAULT_ACTIVITY_FILTERS,
  activityAuditFilterOptions,
  cleanActivityFilters,
  filterActivityAuditItems,
} from './activityAuditFilters';
import './ActivityTimelinePanel.css';
import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';

export default function ActivityTimelinePanel({ navigateTo }) {
  const [filters, setFilters] = useState(DEFAULT_ACTIVITY_FILTERS);
  const [applied, setApplied] = useState(DEFAULT_ACTIVITY_FILTERS);
  const [timeline, setTimeline] = useState({ items: [] });
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const allItems = useMemo(() => timeline.items || [], [timeline]);
  const items = useMemo(() => filterActivityAuditItems(allItems, applied), [allItems, applied]);
  const filterOptions = useMemo(() => activityAuditFilterOptions(allItems), [allItems]);

  useEffect(() => { loadTimeline(applied, setTimeline, setNotice, setLoading); }, [applied]);
  const applyFilters = (event) => {
    event.preventDefault();
    setApplied(cleanActivityFilters(filters));
  };
  const resetFilters = () => {
    setFilters(DEFAULT_ACTIVITY_FILTERS);
    setApplied(DEFAULT_ACTIVITY_FILTERS);
  };

  return (
    <section className="glass-card activity-panel">
      <PanelHeader loading={loading} onRefresh={() => loadTimeline(applied, setTimeline, setNotice, setLoading)} />
      <FilterForm filters={filters} onChange={setFilters} onReset={resetFilters} onSubmit={applyFilters} options={filterOptions} />
      {notice && <div className="activity-empty compact">{notice}</div>}
      {!notice && <TimelineSummary generatedAt={timeline.generated_at} items={items} total={allItems.length} />}
      {!notice && <TimelineList items={items} loading={loading} navigateTo={navigateTo} />}
    </section>
  );
}

function PanelHeader({ loading, onRefresh }) {
  return (
    <div className="activity-head">
      <div>
        <p className="activity-eyebrow"><Activity size={14} /> PROCESSING</p>
        <h2>处理记录</h2>
        <p>一条外部消息从收到、识别，到变成任务或动作的完整过程。</p>
      </div>
      <button className="btn btn-secondary" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw size={15} className={loading ? 'spin-animation' : ''} /> 刷新
      </button>
    </div>
  );
}

function FilterForm({ filters, onChange, onReset, onSubmit, options }) {
  const { language } = useI18n();
  const english = language === 'en-US';
  const idFilterCount = ACTIVITY_ID_FILTER_KEYS.filter(key => String(filters[key] || '').trim()).length;
  const hasIdFilter = idFilterCount > 0;
  const idLabels = { conversationId: english ? 'Conversation ID' : '对话 ID', inboxItemId: english ? 'Inbox item ID' : '收件 ID', proposalId: english ? 'Proposal ID' : '提案 ID', issueId: english ? 'Task ID' : '任务 ID' };
  const update = (field) => (event) => onChange((current) => ({ ...current, [field]: event.target.value }));
  return (
    <form className="activity-filter" onSubmit={onSubmit}>
      <label><span className="ds-mono-label">Source</span><input value={filters.source} onChange={update('source')} placeholder="fixture-cli" /></label>
      <label><span className="ds-mono-label">Since</span><input value={filters.since} onChange={update('since')} placeholder="2026-07-06T00:00:00Z" /></label>
      <label><span className="ds-mono-label">Until</span><input value={filters.until} onChange={update('until')} placeholder="2026-07-07T00:00:00Z" /></label>
      <AuditSelect label="Stage" onChange={update('stage')} options={options.stages} value={filters.stage} />
      <AuditSelect label="Status" onChange={update('status')} options={options.statuses} value={filters.status} />
      <AuditSelect label="Decision" onChange={update('decision')} options={options.decisions} value={filters.decision} />
      <details className="settings-disclosure activity-id-filters" open={hasIdFilter}>
        <summary>{english ? 'Find by ID' : '按 ID 查找'}{hasIdFilter ? ` (${idFilterCount})` : ''}</summary>
        <div className="settings-disclosure-content activity-filter">
          {ACTIVITY_ID_FILTER_KEYS.map(key => (
            <label key={key}><span className="ds-mono-label">{idLabels[key] || key}</span><input value={filters[key]} onChange={update(key)} /></label>
          ))}
        </div>
      </details>
      <button className="btn btn-secondary" type="submit"><Search size={15} /> 查询</button>
      <button className="btn btn-secondary" onClick={onReset} type="button">重置</button>
    </form>
  );
}

function AuditSelect({ label, onChange, options, value }) {
  return (
    <label><span className="ds-mono-label">{label}</span><select onChange={onChange} value={value}>
      <option value="">All</option>
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select></label>
  );
}

function TimelineSummary({ generatedAt, items, total }) {
  return (
    <div className="activity-summary">
      <span>{items.length} / {total} nodes</span>
      <span>generated {formatTime(generatedAt)}</span>
      <span><ShieldCheck size={13} /> summaries are redacted</span>
    </div>
  );
}

function TimelineList({ items, loading, navigateTo }) {
  if (loading && !items.length) return <PanelLoader label="正在拼接 Activity 时间线…" />;
  if (!items.length) return <div className="activity-empty">暂无可追踪 activity。可按 source / inbox / proposal / issue 缩小范围。</div>;
  return <div className="activity-list">{items.map((node) => <TimelineNode key={node.id} navigateTo={navigateTo} node={node} />)}</div>;
}

function TimelineNode({ navigateTo, node }) {
  const failed = isFailed(node);
  return (
    <article className={`activity-node ${failed ? 'failed' : ''} ${node.kind === 'policy_decision' ? 'policy' : ''}`}>
      <div className="activity-rail-dot">{failed ? <AlertTriangle size={13} /> : node.stage.slice(0, 1)}</div>
      <div className="activity-node-body">
        <div className="activity-node-top">
          <span className={`activity-stage ${node.kind}`}>{node.stage}</span>
          <span className="activity-time">{formatTime(node.at)}</span>
        </div>
        <h3>{node.title || node.kind}</h3>
        <p>{node.summary || 'No redacted summary.'}</p>
        <div className="activity-meta">
          <span>Status: <strong>{node.status || 'recorded'}</strong></span>
          {node.decision && <span>Decision: <strong>{node.decision}</strong></span>}
        </div>
        <NodeLinks navigateTo={navigateTo} node={node} />
        <details className="activity-refs"><summary>refs</summary><pre>{JSON.stringify(node.refs || {}, null, 2)}</pre></details>
      </div>
    </article>
  );
}

function NodeLinks({ navigateTo, node }) {
  const links = Object.entries(node.links || {}).filter(([, href]) => href);
  const issueId = Number(node.refs?.issue_id || 0);
  const sessionId = node.refs?.session_id || '';
  return (
    <div className="activity-links">
      {issueId > 0 && navigateTo && <button onClick={() => navigateTo('tasks', `xw:work:issues:${issueId}`)} type="button"><Link2 size={13} /> Work #{issueId}</button>}
      {sessionId && navigateTo && <button onClick={() => navigateTo('sessions', null, sessionId)} type="button"><Link2 size={13} /> Session</button>}
      {issueId > 0 && <a href={`/api/issues/${issueId}`} rel="noreferrer" target="_blank"><Link2 size={13} /> issue API</a>}
      {links.map(([label, href]) => <a href={href} key={`${label}:${href}`} rel="noreferrer" target="_blank"><Link2 size={13} /> {label}</a>)}
    </div>
  );
}

function loadTimeline(filters, setTimeline, setNotice, setLoading) {
  setLoading(true);
  assistantApi.getPiActivityTimeline(filters)
    .then((data) => { setTimeline(data || { items: [] }); setNotice(''); })
    .catch((err) => {
      if (err.status === 404) setNotice('当前 runtime 尚未启用 Activity API。');
      else message.error(err.message || '加载 Activity timeline 失败');
    })
    .finally(() => setLoading(false));
}

function isFailed(node) {
  return /fail|error|deny|denied/i.test(`${node.status} ${node.summary} ${node.decision}`);
}

function formatTime(value) {
  if (!value) return 'unknown time';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}
