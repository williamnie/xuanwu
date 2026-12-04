import { MemoryDigestCard } from './memory/MemoryDigestCard.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileInput, Plus, RefreshCw } from 'lucide-react';
import { piMemoryApi, piMemoryImportApi } from '../api/piMemoryClient';
import { autonomyRulesApi } from '../api/sourcePlugins.js';
import { PanelLoader } from '../components/TurtleLoader';
import { selectProjects, useDataStore } from '../store/dataStore';
import { message } from '../store/toastStore';
import { MemoryCard } from './memory/MemoryCard.jsx';
import { MemoryCreateForm } from './memory/MemoryCreateForm.jsx';
import { MemoryBulkBar, MemoryExportControl, MemoryFilters } from './memory/MemoryToolbar.jsx';
import {
  bulkConfirmTargets, bulkDisableTargets, DEFAULT_FILTERS, draftChanged, exportFilename, listFilter, PENDING_STATUS,
} from './memory/memoryPageModel.js';
import { clearNavigationIntent, MEMORY_FILTER_INTENT, MESSAGES_CHAT_INTENT, peekNavigationIntent, setNavigationIntent } from './navigationIntent.js';
import './PiMemoryPanel.css';
import { tx } from '../i18n/tx.js';

// TD-9 第 3 节：助理 · 记忆。按事实 / 情景 / 程序浏览，显示权威与来源，确认推断记忆、撤销放权与导出；
// 导入在同一页的「导入记忆」分区（onOpenImport）。
export default function PiMemoryPanel({ navigateTo, onOpenImport }) {
  const projects = useDataStore(selectProjects);
  const state = usePiMemoryPage();
  const [panel, setPanel] = useState('');
  const openSource = source => {
    if (!source.chatId || !navigateTo) return;
    setNavigationIntent(MESSAGES_CHAT_INTENT, source.chatId);
    navigateTo('messages');
  };
  return (
    <section className="pi-memory-panel e2b-terminal-window" aria-busy={state.loading}>
      <header className="e2b-window-header">
        <span aria-hidden="true" className="e2b-window-dots"><span className="e2b-dot" /><span className="e2b-dot" /><span className="e2b-dot" /></span>
        <div className="e2b-window-title"><span className="e2b-window-tag">MEMORY</span></div>
        <div className="e2b-window-meta">
          <span className="e2b-meta-code font-mono">{state.items.length} SHOWN · {state.pendingCount} PENDING</span>
          <button aria-label={tx('s.PiMemoryPanel.1')} className="pi-memory-refresh" disabled={state.loading} onClick={state.load} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} /></button>
        </div>
      </header>
      <div className="pi-memory-panel__body">
        <MemoryDigestCard refreshKey={state.items} />
        <div className="pi-memory-panel__intro">
          <p className="pi-memory-panel__description">{tx('s.PiMemoryPanel.2')}</p>
          <div className="pi-memory-panel__entry">
            {onOpenImport ? (
              <button className="btn btn-secondary" onClick={onOpenImport} type="button">
                <FileInput size={14} />{tx('s.PiMemoryPanel.3')}{state.importPending ? tx('s.PiMemoryPanel.4', { importPending: state.importPending }) : ''}
              </button>
            ) : null}
            <button aria-expanded={panel === 'create'} className="btn btn-secondary" onClick={() => setPanel(panel === 'create' ? '' : 'create')} type="button">
              <Plus size={14} />{tx('s.PiMemoryPanel.5')}</button>
            <MemoryExportControl busy={state.busy === 'export'} includeDisabled={state.includeDisabled} onExport={state.exportMarkdown} onIncludeDisabledChange={state.setIncludeDisabled} />
          </div>
        </div>
        {panel === 'create' ? <MemoryCreateForm onCreated={state.load} /> : null}
        <MemoryFilters filters={state.filters} onChange={state.setFilters} pendingCount={state.pendingCount} projects={projects} />
        <MemoryBulkBar
          busy={state.busy}
          confirmCount={bulkConfirmTargets(state.items).length}
          confirming={state.bulkConfirming}
          disableCount={bulkDisableTargets(state.items).length}
          onCancel={() => state.setBulkConfirming('')}
          onConfirm={state.runBulk}
          onRequest={state.setBulkConfirming}
        />
        {state.error ? <div className="pi-memory-error" role="alert">{state.error}</div> : null}
        {state.loading && state.items.length === 0 ? <PanelLoader label={tx('s.PiMemoryPanel.6')} /> : null}
        {!state.loading && !state.error && state.items.length === 0 ? <p className="pi-memory-empty">{tx('s.PiMemoryPanel.7')}</p> : null}
        {state.items.length > 0 ? (
          <div className="pi-memory-list">
            {state.items.map(item => (
              <MemoryCard
                busy={state.busy}
                draft={state.drafts[item.id]}
                history={state.histories[item.id]}
                item={item}
                key={item.id}
                onAction={state.action}
                onDraftChange={state.updateDraft}
                onOpenSource={openSource}
                onToggleHistory={state.toggleHistory}
                projects={projects}
              />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function initialFilters() {
  const intent = peekNavigationIntent(MEMORY_FILTER_INTENT);
  return intent && typeof intent === 'object' ? { ...DEFAULT_FILTERS, ...intent } : DEFAULT_FILTERS;
}

function usePiMemoryPage() {
  const [filters, setFilters] = useState(initialFilters);
  useEffect(() => { clearNavigationIntent(MEMORY_FILTER_INTENT); }, []);
  const [items, setItems] = useState([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [importPending, setImportPending] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [histories, setHistories] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [bulkConfirming, setBulkConfirming] = useState('');
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    try {
      const [list, pending, imports] = await Promise.all([
        piMemoryApi.list(listFilter(filters)),
        piMemoryApi.list({ status: PENDING_STATUS }),
        piMemoryImportApiCounts(),
      ]);
      if (requestId !== requestRef.current) return;
      setItems(Array.isArray(list) ? list : []);
      setPendingCount(Array.isArray(pending) ? pending.length : 0);
      setImportPending(imports);
      setDrafts({});
      setError('');
    } catch (err) {
      if (requestId === requestRef.current) setError(err.message || tx('s.PiMemoryPanel.8'));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [filters]);
  // 关键词输入防抖；其余筛选变化同样走这里。
  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, filters.q ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, filters.q]);

  const action = useCallback(async (item, name, draft) => {
    setBusy(`${item.id}:${name}`);
    try {
      await runMemoryAction(item, name, draft);
      message.success(ACTION_SUCCESS[name] || tx('s.PiMemoryPanel.9'));
      setHistories(current => ({ ...current, [item.id]: undefined }));
      await load();
    } catch (err) {
      message.error(err.message || tx('s.PiMemoryPanel.10'));
    } finally {
      setBusy('');
    }
  }, [load]);

  const runBulk = useCallback(async (kind) => {
    const targets = kind === 'confirm' ? bulkConfirmTargets(items) : bulkDisableTargets(items);
    setBusy(`bulk:${kind}`);
    try {
      if (kind === 'confirm') {
        // 逐条确认（每条走 TD-4 的 confirm），失败的留在列表里。
        const results = await Promise.allSettled(targets.map(item => piMemoryApi.confirm(item.id, { expectedRevision: item.revision })));
        const failed = results.filter(result => result.status === 'rejected').length;
        if (failed) message.error(tx('s.PiMemoryPanel.11', { value: targets.length - failed, failed }));
        else message.success(tx('s.PiMemoryPanel.12', { targetsLength: targets.length }));
      } else {
        const result = await piMemoryApi.batch({ action: 'disable', ids: targets.map(item => item.id) });
        message.success(tx('s.PiMemoryPanel.13', { length: (result?.updated || []).length }));
      }
      setBulkConfirming('');
      await load();
    } catch (err) {
      message.error(err.message || tx('s.PiMemoryPanel.14'));
    } finally {
      setBusy('');
    }
  }, [items, load]);

  const toggleHistory = useCallback(async (item) => {
    if (histories[item.id]) {
      setHistories(current => ({ ...current, [item.id]: undefined }));
      return;
    }
    setHistories(current => ({ ...current, [item.id]: { loading: true } }));
    try {
      const entries = await piMemoryApi.history(item.id);
      setHistories(current => ({ ...current, [item.id]: { entries } }));
    } catch (err) {
      setHistories(current => ({ ...current, [item.id]: { error: err.message || tx('s.PiMemoryPanel.15') } }));
    }
  }, [histories]);

  const exportMarkdown = useCallback(async () => {
    setBusy('export');
    try {
      const text = await piMemoryApi.exportMarkdown({ includeDisabled });
      downloadText(text, exportFilename());
    } catch (err) {
      message.error(err.message || tx('s.PiMemoryPanel.16'));
    } finally {
      setBusy('');
    }
  }, [includeDisabled]);

  const updateDraft = useCallback((id, value) => setDrafts(current => ({ ...current, [id]: value })), []);
  return {
    action, bulkConfirming, busy, drafts, error, exportMarkdown, filters, histories, importPending, includeDisabled, items, load,
    loading, pendingCount, runBulk, setBulkConfirming, setFilters, setIncludeDisabled, toggleHistory, updateDraft,
  };
}

/** 导入入口上的待筛选数量（不触发扫描）；读不到时不影响记忆列表。 */
async function piMemoryImportApiCounts() {
  try {
    const result = await piMemoryImportApi.candidates('new');
    return Number(result?.counts?.new) || 0;
  } catch {
    return 0;
  }
}

const ACTION_SUCCESS = {
  revoke: tx('s.PiMemoryPanel.17'), confirm: tx('s.PiMemoryPanel.18'), reject: tx('s.PiMemoryPanel.19'), save: tx('s.PiMemoryPanel.20'), enable: tx('s.PiMemoryPanel.21'),
  disable: tx('s.PiMemoryPanel.22'), pin: tx('s.PiMemoryPanel.23'), forget: tx('s.PiMemoryPanel.24'),
};

/** TD-9 3.3：受管记忆的撤销走 TD-3 规则接口（mode → ask），由规则同步记忆。 */
function runMemoryAction(item, name, draft) {
  if (name === 'revoke') return autonomyRulesApi.setMode(item.source_id, 'ask');
  if (name === 'confirm') return piMemoryApi.confirm(item.id, { content: draftChanged(item, draft) ? draft.trim() : undefined, expectedRevision: item.revision });
  if (name === 'reject') return piMemoryApi.reject(item.id, { expectedRevision: item.revision });
  if (name === 'pin') return piMemoryApi.pin(item.id);
  if (name === 'enable') return piMemoryApi.enable(item.id);
  if (name === 'disable') return piMemoryApi.disable(item.id);
  if (name === 'forget') return piMemoryApi.forget(item.id);
  if (name === 'save') return piMemoryApi.update(item.id, { content: String(draft || '').trim(), expected_revision: item.revision });
  return Promise.reject(new Error(tx('s.PiMemoryPanel.25', { name })));
}

function downloadText(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
