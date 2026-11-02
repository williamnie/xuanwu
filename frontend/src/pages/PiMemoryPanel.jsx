import { useCallback, useEffect, useRef, useState } from 'react';
import { FileInput, Plus, RefreshCw } from 'lucide-react';
import { piMemoryApi, piMemoryImportApi } from '../api/piMemoryClient';
import { autonomyRulesApi } from '../api/sourcePlugins.js';
import { PanelLoader } from '../components/TurtleLoader';
import { selectProjects, useDataStore } from '../store/dataStore';
import { message } from '../store/toastStore';
import { MemoryCard } from './memory/MemoryCard.jsx';
import { MemoryCreateForm } from './memory/MemoryCreateForm.jsx';
import MemoryImportPanel from './memory/MemoryImportPanel.jsx';
import { MemoryBulkBar, MemoryExportControl, MemoryFilters } from './memory/MemoryToolbar.jsx';
import {
  bulkConfirmTargets, bulkDisableTargets, DEFAULT_FILTERS, draftChanged, exportFilename, listFilter, PENDING_STATUS,
} from './memory/memoryPageModel.js';
import { clearNavigationIntent, MEMORY_FILTER_INTENT, MESSAGES_CHAT_INTENT, peekNavigationIntent, setNavigationIntent } from './navigationIntent.js';
import './PiMemoryPanel.css';

// TD-9 第 3 节 / TD-5 第 7 节：设置 · 高级 · 记忆。按事实 / 情景 / 程序浏览，显示权威与来源，
// 确认推断记忆、撤销放权、导入与导出。
export default function PiMemoryPanel({ navigateTo }) {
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
          <button aria-label="刷新记忆" className="pi-memory-refresh" disabled={state.loading} onClick={state.load} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} /></button>
        </div>
      </header>
      <div className="pi-memory-panel__body">
        <div className="pi-memory-panel__intro">
          <p className="pi-memory-panel__description">
            玄武会记住可复用的偏好、决策、工作方法、问题根因、修复方式和验证经验；同一条记忆会更新而不是重复追加。
            任务和执行的当前状态始终以实时数据为准，不会保存为记忆。从消息里推断出的记忆要你确认后才算"我说的"；放权规则同步来的记忆只能撤销。
          </p>
          <div className="pi-memory-panel__entry">
            <button aria-expanded={panel === 'import'} className="btn btn-secondary" onClick={() => setPanel(panel === 'import' ? '' : 'import')} type="button">
              <FileInput size={14} />导入{state.importPending ? ` · ${state.importPending}` : ''}
            </button>
            <button aria-expanded={panel === 'create'} className="btn btn-secondary" onClick={() => setPanel(panel === 'create' ? '' : 'create')} type="button">
              <Plus size={14} />手动添加
            </button>
            <MemoryExportControl busy={state.busy === 'export'} includeDisabled={state.includeDisabled} onExport={state.exportMarkdown} onIncludeDisabledChange={state.setIncludeDisabled} />
          </div>
        </div>
        {panel === 'import' ? <MemoryImportPanel onImported={state.load} /> : null}
        {panel === 'create' ? <MemoryCreateForm onCreated={state.load} /> : null}
        <MemoryFilters filters={state.filters} onChange={state.setFilters} pendingCount={state.pendingCount} />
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
        {state.loading && state.items.length === 0 ? <PanelLoader label="正在读取记忆…" /> : null}
        {!state.loading && !state.error && state.items.length === 0 ? <p className="pi-memory-empty">没有符合筛选条件的记忆。</p> : null}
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
      if (requestId === requestRef.current) setError(err.message || '读取记忆失败');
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
      message.success(ACTION_SUCCESS[name] || '记忆已更新');
      setHistories(current => ({ ...current, [item.id]: undefined }));
      await load();
    } catch (err) {
      message.error(err.message || '更新记忆失败');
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
        if (failed) message.error(`${targets.length - failed} 条已确认，${failed} 条失败`);
        else message.success(`${targets.length} 条推断记忆已确认`);
      } else {
        const result = await piMemoryApi.batch({ action: 'disable', ids: targets.map(item => item.id) });
        message.success(`${(result?.updated || []).length} 条记忆已停用`);
      }
      setBulkConfirming('');
      await load();
    } catch (err) {
      message.error(err.message || '批量操作失败');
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
      setHistories(current => ({ ...current, [item.id]: { error: err.message || '读取历史失败' } }));
    }
  }, [histories]);

  const exportMarkdown = useCallback(async () => {
    setBusy('export');
    try {
      const text = await piMemoryApi.exportMarkdown({ includeDisabled });
      downloadText(text, exportFilename());
    } catch (err) {
      message.error(err.message || '导出失败');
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
  revoke: '已撤销放权，规则改回问我', confirm: '已确认', reject: '已否决', save: '已保存', enable: '已启用',
  disable: '已停用', pin: '已 Pin', forget: '已遗忘',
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
  return Promise.reject(new Error(`不支持的记忆操作：${name}`));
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
