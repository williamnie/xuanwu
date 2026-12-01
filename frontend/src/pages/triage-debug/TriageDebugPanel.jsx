import { useCallback, useEffect, useRef, useState } from 'react';
import { Bug, Download, RefreshCw } from 'lucide-react';
import { inboxApi } from '../../api/inbox.js';
import { projectsApi } from '../../api/projects.js';
import { message } from '../../store/toastStore.js';
import TriageAnnotationForm from './TriageAnnotationForm.jsx';
import {
  ANNOTATED_FILTER_OPTIONS, DEFAULT_FILTERS, STATUS_FILTER_OPTIONS, conclusionView, filtersQuery, labelsJsonl, prettyJson,
  replaceRunAnnotation, runChatTitle, runFacts, runMeta, runStatusView, snapshotMessages, trimmedNotes, validationView,
} from './triageDebugModel.js';
import './TriageDebug.css';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

// TD-5 第 7 节：设置 · 高级 · 处理记录 · 分拣调试。按会话、按 run 看分拣输入（上下文快照）、输出、校验结果、token；
// 可标注"判断错了"及期望结论，写入 TD-1 的标注集。本区块不放主色实底按钮。
export default function TriageDebugPanel() {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [runs, setRuns] = useState([]);
  const [page, setPage] = useState({ hasMore: false, nextBefore: null });
  const [chats, setChats] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [state, setState] = useState({ loading: true, detailLoading: false, error: '', busy: '' });
  // 列表请求序号：筛选 / 刷新 / 翻页的响应可能乱序到达，只采用最后一次发出的请求。
  const listRequest = useRef(0);

  useEffect(() => {
    inboxApi.listChats().then(list => setChats(Array.isArray(list) ? list : [])).catch(() => setChats([]));
    projectsApi.getProjects().then(list => setProjects(Array.isArray(list) ? list : [])).catch(() => setProjects([]));
  }, []);

  const load = useCallback(async (nextFilters, before = 0) => {
    const requestId = ++listRequest.current;
    setState(previous => ({ ...previous, loading: true }));
    try {
      const result = await inboxApi.listTriageRuns({ ...filtersQuery(nextFilters), before });
      if (requestId !== listRequest.current) return;
      const items = Array.isArray(result?.items) ? result.items : [];
      setRuns(current => before ? [...current, ...items] : items);
      setPage({ hasMore: Boolean(result?.has_more), nextBefore: result?.next_before ?? null });
      if (!before) setSelectedId(current => items.some(item => item.id === current) ? current : items[0]?.id ?? null);
      setState(previous => ({ ...previous, loading: false, error: '' }));
    } catch (error) {
      if (requestId !== listRequest.current) return;
      setState(previous => ({ ...previous, loading: false, error: error.status === 404 ? tx('s.triage-debug.TriageDebugPanel.1') : (error.message || tx('s.triage-debug.TriageDebugPanel.2')) }));
    }
  }, []);
  useEffect(() => { void load(filters); }, [filters, load]);

  useEffect(() => {
    // 换选中的 run 时立即丢掉旧详情：新详情到达前不能再对旧 run 标注或撤销。
    setDetail(null);
    if (!selectedId) { setState(previous => ({ ...previous, detailLoading: false })); return undefined; }
    let cancelled = false;
    setState(previous => ({ ...previous, detailLoading: true }));
    inboxApi.getTriageRun(selectedId)
      .then(result => { if (!cancelled && result?.run?.id === selectedId) setDetail(result); })
      .catch(error => { if (!cancelled) { setDetail(null); message.error(error.message || tx('s.triage-debug.TriageDebugPanel.3')); } })
      .finally(() => { if (!cancelled) setState(previous => ({ ...previous, detailLoading: false })); });
    return () => { cancelled = true; };
  }, [selectedId]);

  const withBusy = async (busy, work) => {
    setState(previous => ({ ...previous, busy }));
    try { return await work(); } finally { setState(previous => ({ ...previous, busy: '' })); }
  };
  const applyAnnotation = (runId, annotation) => {
    setRuns(current => replaceRunAnnotation(current, runId, annotation));
    setDetail(current => current?.run?.id === runId ? { ...current, run: { ...current.run, annotation: annotation || null } } : current);
  };
  const saveAnnotation = runId => payload => withBusy('save', async () => {
    const result = await inboxApi.saveTriageAnnotation(runId, payload);
    applyAnnotation(runId, result?.annotation);
    message.success(tx('s.triage-debug.TriageDebugPanel.4'));
  });
  const removeAnnotation = runId => () => withBusy('remove', async () => {
    await inboxApi.removeTriageAnnotation(runId);
    applyAnnotation(runId, null);
    message.success(tx('s.triage-debug.TriageDebugPanel.5'));
  });
  const exportLabels = () => withBusy('export', async () => {
    const result = await inboxApi.exportTriageAnnotations();
    const count = Array.isArray(result?.labels) ? result.labels.length : 0;
    if (count === 0) { message.info(tx('s.triage-debug.TriageDebugPanel.6')); return; }
    downloadText(labelsJsonl(result), `xuanwu-triage-labels-${new Date().toISOString().slice(0, 10)}.jsonl`);
  }).catch(error => message.error(error.message || tx('s.triage-debug.TriageDebugPanel.7')));

  // 只渲染与当前选择一致的详情（双保险：旧请求即便晚到也不会接上新选择的标注操作）。
  const currentDetail = detail && detail.run?.id === selectedId ? detail : null;

  return (
    <section className="settings-matrix-block triage-debug" aria-busy={state.loading}>
      <div className="triage-debug-head">
        <div className="settings-block-title"><Bug size={14} /> {tx('s.triage-debug.TriageDebugPanel.8')}</div>
        <div className="triage-debug-head-actions">
          <button className="btn btn-secondary" data-action="export" disabled={Boolean(state.busy)} onClick={exportLabels} type="button">
            <Download size={14} />{tx('s.triage-debug.TriageDebugPanel.9')}</button>
          <button aria-label={tx('s.triage-debug.TriageDebugPanel.10')} className="btn btn-secondary" disabled={state.loading} onClick={() => load(filters)} type="button">
            <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />{tx('s.triage-debug.TriageDebugPanel.11')}</button>
        </div>
      </div>
      <p className="triage-debug-copy">{tx('s.triage-debug.TriageDebugPanel.12')}</p>
      <TriageDebugFilters chats={chats} filters={filters} onChange={patch => setFilters(current => ({ ...current, ...patch }))} />
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}
      <div className="triage-debug-body">
        <TriageRunList
          hasMore={page.hasMore}
          loading={state.loading}
          onLoadMore={() => load(filters, page.nextBefore)}
          onSelect={setSelectedId}
          runs={runs}
          selectedId={selectedId}
        />
        <TriageRunDetail
          busy={state.busy}
          detail={currentDetail}
          loading={state.detailLoading}
          onRemove={currentDetail ? removeAnnotation(currentDetail.run.id) : undefined}
          onSave={currentDetail ? saveAnnotation(currentDetail.run.id) : undefined}
          projects={projects}
        />
      </div>
    </section>
  );
}

export function TriageDebugFilters({ chats = [], filters, onChange }) {
  return (
    <div className="triage-debug-filters">
      <label>
        <span className="ds-mono-label">CHAT</span>
        <select aria-label={tx('s.triage-debug.TriageDebugPanel.13')} className="form-control" onChange={event => onChange({ chatId: event.target.value })} value={filters.chatId}>
          <option value="">{tx('s.triage-debug.TriageDebugPanel.14')}</option>
          {chats.map(chat => <option key={chat.id} value={String(chat.id)}>{chat.label || chat.chat_key || tx('s.triage-debug.TriageDebugPanel.15', { id: chat.id })}</option>)}
        </select>
      </label>
      <label>
        <span className="ds-mono-label">STATUS</span>
        <select aria-label={tx('s.triage-debug.TriageDebugPanel.16')} className="form-control" onChange={event => onChange({ status: event.target.value })} value={filters.status}>
          {STATUS_FILTER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label>
        <span className="ds-mono-label">LABEL</span>
        <select aria-label={tx('s.triage-debug.TriageDebugPanel.17')} className="form-control" onChange={event => onChange({ annotated: event.target.value })} value={filters.annotated}>
          {ANNOTATED_FILTER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
  );
}

export function TriageRunList({ runs = [], selectedId = null, loading = false, hasMore = false, onSelect, onLoadMore }) {
  if (loading && runs.length === 0) return <p className="triage-debug-copy"><RefreshCw className="is-spinning" size={14} />{tx('s.triage-debug.TriageDebugPanel.18')}</p>;
  if (runs.length === 0) return <div className="settings-empty-state">{tx('s.triage-debug.TriageDebugPanel.19')}</div>;
  return (
    <div className="triage-run-list">
      <ul aria-label={tx('s.triage-debug.TriageDebugPanel.20')}>
        {runs.map(run => {
          const status = runStatusView(run.status);
          const predicted = conclusionView(run.predicted);
          return (
            <li key={run.id}>
              <button aria-current={run.id === selectedId ? 'true' : undefined} className="triage-run-item" onClick={() => onSelect(run.id)} type="button">
                <span className="triage-run-title">
                  <span className="status-dot triage-run-dot" data-tone={status.tone} />
                  <strong>{runChatTitle(run)}</strong>
                  <span className="ds-mono-label">#{run.id}</span>
                </span>
                <span className="triage-run-meta">
                  {run.predicted ? <span className="triage-debug-pill" data-tone={predicted.tone}>{predicted.label}</span> : <span className="triage-debug-pill">{status.label}</span>}
                  {run.annotation ? <span className="triage-debug-pill" data-tone="warning">LABELED</span> : null}
                  <small className="ds-mono-label">{runMeta(run)}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hasMore ? <button className="btn btn-secondary" disabled={loading} onClick={onLoadMore} type="button">{loading ? tx('s.triage-debug.TriageDebugPanel.21') : tx('s.triage-debug.TriageDebugPanel.22')}</button> : null}
    </div>
  );
}

export function TriageRunDetail({ detail, loading = false, projects = [], busy = '', onSave, onRemove }) {
  if (!detail) {
    return <div className="triage-run-detail triage-debug-muted">{loading ? tx('s.triage-debug.TriageDebugPanel.23') : tx('s.triage-debug.TriageDebugPanel.24')}</div>;
  }
  const { run, input, output, decisions = [] } = detail;
  const validation = validationView(output?.validation);
  const trimmed = trimmedNotes(input);
  return (
    <article aria-busy={loading} className="triage-run-detail">
      <header className="triage-run-detail-head">
        <strong>{runChatTitle(run)}</strong>
        <span className="ds-mono-label">{String(run.chat?.source || '').toUpperCase()} · RUN #{run.id} · {run.prompt_version}</span>
      </header>
      <dl className="triage-debug-facts">
        {runFacts(run, input, formatTime).map(fact => (
          <div className="triage-debug-fact" key={fact.key}>
            <dt>{fact.label}</dt>
            <dd data-tone={fact.tone || undefined}>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {run.error ? <div className="settings-inline-error" role="alert">{run.error}</div> : null}

      <section className="triage-debug-section" aria-label={tx('s.triage-debug.TriageDebugPanel.25')}>
        <h4 className="ds-mono-label">01 · INPUT · CONTEXT SNAPSHOT</h4>
        {input ? (
          <>
            {trimmed.length ? <p className="triage-debug-muted">{trimmed.join(tx('s.triage-debug.TriageDebugPanel.26'))}</p> : null}
            <ol className="triage-snapshot">
              {snapshotMessages(input).map(item => (
                <li data-role={item.role} key={`${item.ref}:${item.event_id}`}>
                  <span className="ds-mono-label">{item.role} · {item.ref} · {item.actor} · {formatTime(item.occurred_at)}</span>
                  <span>{item.summary}</span>
                </li>
              ))}
            </ol>
          </>
        ) : <p className="triage-debug-muted">{tx('s.triage-debug.TriageDebugPanel.27')}</p>}
      </section>

      <section className="triage-debug-section" aria-label={tx('s.triage-debug.TriageDebugPanel.28')}>
        <h4 className="ds-mono-label">02 · OUTPUT · DECISIONS</h4>
        {decisions.length ? (
          <ul className="triage-decisions">
            {decisions.map(decision => {
              const view = conclusionView(decision.conclusion);
              return (
                <li key={decision.id}>
                  <span className="triage-debug-pill" data-tone={view.tone}>{view.label}</span>
                  <span>{decision.reason || view.text}</span>
                  <small className="ds-mono-label">{decision.event_ids?.length || 0} MSG{decision.status === 'superseded' ? ' · SUPERSEDED' : ''}</small>
                </li>
              );
            })}
          </ul>
        ) : <p className="triage-debug-muted">{tx('s.triage-debug.TriageDebugPanel.29')}</p>}
        {output?.model_output ? (
          <details className="triage-debug-raw">
            <summary>{tx('s.triage-debug.TriageDebugPanel.30')}</summary>
            <pre>{prettyJson(output.model_output)}</pre>
          </details>
        ) : null}
        {output?.raw?.length ? (
          <details className="triage-debug-raw">
            <summary>{tx('s.triage-debug.TriageDebugPanel.31')}{output.raw.length}{tx('s.triage-debug.TriageDebugPanel.32')}</summary>
            <pre>{prettyJson(output.raw)}</pre>
          </details>
        ) : null}
      </section>

      <section className="triage-debug-section" aria-label={tx('s.triage-debug.TriageDebugPanel.33')}>
        <h4 className="ds-mono-label">03 · VALIDATION</h4>
        <p className="triage-debug-validation">
          <span className="triage-debug-pill" data-tone={validation.tone}>{validation.label}</span>
          <span>{validation.text}</span>
        </p>
        {output?.notes?.length ? (
          <ul className="triage-debug-notes">{output.notes.map((note, index) => <li key={`${index}:${note}`}>{note}</li>)}</ul>
        ) : null}
      </section>

      <section className="triage-debug-section" aria-label={tx('s.triage-debug.TriageDebugPanel.34')}>
        <h4 className="ds-mono-label">04 · LABEL</h4>
        <TriageAnnotationForm busy={busy} onRemove={onRemove} onSave={onSave} projects={projects} run={run} />
      </section>
    </article>
  );
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}

function downloadText(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
