import { assistantApi } from '../api/assistant.js';
import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Link2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { PanelLoader } from '../components/TurtleLoader';
import { message } from '../store/toastStore';
import {
  ACTIVITY_ID_FILTER_KEYS,
  DEFAULT_ACTIVITY_FILTERS,
  activityAuditFilterOptions,
  cleanActivityFilters,
  filterActivityAuditItems,
} from './activityAuditFilters';
import './ActivityTimelinePanel.css';
import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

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
        <h2>{tx('s.ActivityTimelinePanel.1')}</h2>
        <p>{tx('s.ActivityTimelinePanel.2')}</p>
      </div>
      <button className="btn btn-secondary" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw size={15} className={loading ? 'spin-animation' : ''} /> {tx('s.ActivityTimelinePanel.3')}</button>
    </div>
  );
}

function FilterForm({ filters, onChange, onReset, onSubmit, options }) {
  const idFilterCount = ACTIVITY_ID_FILTER_KEYS.filter(key => String(filters[key] || '').trim()).length;
  const hasIdFilter = idFilterCount > 0;
  const idLabels = { conversationId: tx('s.ActivityTimelinePanel.4'), inboxItemId: tx('s.ActivityTimelinePanel.5'), proposalId: tx('s.ActivityTimelinePanel.6'), issueId: tx('s.ActivityTimelinePanel.7') };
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
        <summary>{tx('s.ActivityTimelinePanel.8')}{hasIdFilter ? ` (${idFilterCount})` : ''}</summary>
        <div className="settings-disclosure-content activity-filter">
          {ACTIVITY_ID_FILTER_KEYS.map(key => (
            <label key={key}><span className="ds-mono-label">{idLabels[key] || key}</span><input value={filters[key]} onChange={update(key)} /></label>
          ))}
        </div>
      </details>
      <button className="btn btn-secondary" type="submit"><Search size={15} /> {tx('s.ActivityTimelinePanel.9')}</button>
      <button className="btn btn-secondary" onClick={onReset} type="button">{tx('s.ActivityTimelinePanel.10')}</button>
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
  if (loading && !items.length) return <PanelLoader label={tx('s.ActivityTimelinePanel.11')} />;
  if (!items.length) return <div className="activity-empty">{tx('s.ActivityTimelinePanel.12')}</div>;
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
      if (err.status === 404) setNotice(tx('s.ActivityTimelinePanel.13'));
      else message.error(err.message || tx('s.ActivityTimelinePanel.14'));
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
