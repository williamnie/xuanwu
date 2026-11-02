import { CheckCheck, Download, Search, XCircle } from 'lucide-react';
import { AUTHORITY_OPTIONS, CATEGORY_TABS, PENDING_STATUS, SCOPE_OPTIONS, STATUS_OPTIONS } from './memoryPageModel.js';

/** TD-9 3.1：搜索、层 Tab（spec 5.3）、权威 / 范围 / 状态筛选与"待确认 N"快捷筛选。 */
export function MemoryFilters({ filters, onChange, pendingCount = 0 }) {
  const set = (key, value) => onChange({ ...filters, [key]: value });
  const pending = filters.status === PENDING_STATUS;
  return (
    <div className="pi-memory-filters">
      <div aria-label="记忆层" className="pi-memory-tabs" role="tablist">
        {CATEGORY_TABS.map(tab => (
          <button aria-selected={filters.category === tab.id} key={tab.id || 'all'} onClick={() => set('category', tab.id)} role="tab" type="button">{tab.label}</button>
        ))}
      </div>
      <div className="pi-memory-filter-row">
        <label className="pi-memory-search">
          <Search size={14} />
          <input aria-label="搜索记忆" className="form-control" onChange={event => set('q', event.target.value)} placeholder="搜索正文、key 或会话名" value={filters.q} />
        </label>
        <FilterSelect label="AUTHORITY" onChange={value => set('authority', value)} options={AUTHORITY_OPTIONS} value={filters.authority} />
        <FilterSelect label="SCOPE" onChange={value => set('scope', value)} options={SCOPE_OPTIONS} value={filters.scope} />
        <FilterSelect label="STATUS" onChange={value => set('status', value)} options={[...STATUS_OPTIONS, { id: PENDING_STATUS, label: '待确认' }]} value={filters.status} />
        <button aria-pressed={pending} className="btn btn-secondary pi-memory-pending" onClick={() => set('status', pending ? '' : PENDING_STATUS)} type="button">
          待确认 {pendingCount}
        </button>
      </div>
    </div>
  );
}

function FilterSelect({ label, onChange, options, value }) {
  return (
    <label className="pi-memory-select">
      <span className="pi-memory-label">{label}</span>
      <select className="form-control" onChange={event => onChange(event.target.value)} value={value}>
        <option value="">全部</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
  );
}

/**
 * TD-9 3.3 批量：在筛选结果上"全部确认"（仅推断记忆）与"全部停用"，都要二次确认；
 * 二次确认在本块内展开，不另开模态。
 */
export function MemoryBulkBar({ busy = '', confirmCount, confirming = '', disableCount, onCancel, onConfirm, onRequest }) {
  return (
    <div className="pi-memory-bulk">
      <span className="pi-memory-label">BULK</span>
      <button className="btn btn-secondary" data-bulk="confirm" disabled={Boolean(busy) || confirmCount === 0} onClick={() => onRequest('confirm')} type="button">
        <CheckCheck size={14} />全部确认 · {confirmCount}
      </button>
      <button className="btn btn-secondary" data-bulk="disable" disabled={Boolean(busy) || disableCount === 0} onClick={() => onRequest('disable')} type="button">
        <XCircle size={14} />全部停用 · {disableCount}
      </button>
      {confirming ? (
        <div aria-labelledby="pi-memory-bulk-title" className="pi-memory-confirm" role="alertdialog">
          <span id="pi-memory-bulk-title">
            {confirming === 'confirm'
              ? `把筛选结果里 ${confirmCount} 条推断记忆全部确认为"我说的"？`
              : `停用筛选结果里 ${disableCount} 条记忆？受管记忆不受影响，之后可逐条启用。`}
          </span>
          <div>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onCancel} type="button">取消</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onConfirm(confirming)} type="button">
              {busy === `bulk:${confirming}` ? '处理中…' : confirming === 'confirm' ? '确认全部' : '确认停用'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function MemoryExportControl({ busy = false, includeDisabled, onExport, onIncludeDisabledChange }) {
  return (
    <div className="pi-memory-export">
      <label className="pi-memory-check">
        <input checked={includeDisabled} onChange={event => onIncludeDisabledChange(event.target.checked)} type="checkbox" />
        含已停用
      </label>
      <button className="btn btn-secondary" disabled={busy} onClick={onExport} type="button"><Download size={14} />{busy ? '导出中…' : '导出 Markdown'}</button>
    </div>
  );
}
