import { CheckCheck, Download, Search, XCircle } from 'lucide-react';
import { AUTHORITY_OPTIONS, CATEGORY_TABS, PENDING_STATUS, SCOPE_OPTIONS, STATUS_OPTIONS } from './memoryPageModel.js';
import { tx } from '../../i18n/tx.js';

/** TD-9 3.1：搜索、层 Tab（spec 5.3）、权威 / 范围 / 状态筛选与"待确认 N"快捷筛选。 */
export function MemoryFilters({ filters, onChange, pendingCount = 0, projects = [] }) {
  const set = (key, value) => onChange({ ...filters, [key]: value });
  const byProject = ['project_note', 'imported'].includes(filters.category);
  const pending = filters.status === PENDING_STATUS;
  return (
    <div className="pi-memory-filters">
      <div aria-label={tx('s.memory.MemoryToolbar.1')} className="pi-memory-tabs" role="tablist">
        {CATEGORY_TABS.map(tab => (
          <button aria-selected={filters.category === tab.id} key={tab.id || 'all'} onClick={() => onChange({ ...filters, authority: '', category: tab.id, scope: '', scopeId: '' })} role="tab" type="button">{tab.label}</button>
        ))}
      </div>
      <div className="pi-memory-filter-row">
        <label className="pi-memory-search">
          <Search size={14} />
          <input aria-label={tx('s.memory.MemoryToolbar.2')} className="form-control" onChange={event => set('q', event.target.value)} placeholder={tx('s.memory.MemoryToolbar.3')} value={filters.q} />
        </label>
        {byProject ? (
          <FilterSelect label="PROJECT" onChange={value => set('scopeId', value)} options={projects.map(project => ({ id: String(project.id), label: project.name || project.id }))} value={filters.scopeId} />
        ) : (
          <>
            <FilterSelect label="AUTHORITY" onChange={value => set('authority', value)} options={AUTHORITY_OPTIONS} value={filters.authority} />
            <FilterSelect label="SCOPE" onChange={value => set('scope', value)} options={SCOPE_OPTIONS} value={filters.scope} />
          </>
        )}
        <FilterSelect label="STATUS" onChange={value => set('status', value)} options={[...STATUS_OPTIONS, { id: PENDING_STATUS, label: tx('s.memory.MemoryToolbar.4') }]} value={filters.status} />
        <button aria-pressed={pending} className="btn btn-secondary pi-memory-pending" onClick={() => set('status', pending ? '' : PENDING_STATUS)} type="button">{tx('s.memory.MemoryToolbar.4')} {pendingCount}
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
        <option value="">{tx('s.memory.MemoryToolbar.5')}</option>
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
        <CheckCheck size={14} />{tx('s.memory.MemoryToolbar.6')} {confirmCount}
      </button>
      <button className="btn btn-secondary" data-bulk="disable" disabled={Boolean(busy) || disableCount === 0} onClick={() => onRequest('disable')} type="button">
        <XCircle size={14} />{tx('s.memory.MemoryToolbar.7')} {disableCount}
      </button>
      {confirming ? (
        <div aria-labelledby="pi-memory-bulk-title" className="pi-memory-confirm" role="alertdialog">
          <span id="pi-memory-bulk-title">
            {confirming === 'confirm'
              ? tx('s.memory.MemoryToolbar.8', { confirmCount })
              : tx('s.memory.MemoryToolbar.9', { disableCount })}
          </span>
          <div>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onCancel} type="button">{tx('s.memory.MemoryToolbar.10')}</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onConfirm(confirming)} type="button">
              {busy === `bulk:${confirming}` ? tx('s.memory.MemoryToolbar.11') : confirming === 'confirm' ? tx('s.memory.MemoryToolbar.12') : tx('s.memory.MemoryToolbar.13')}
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
        <input checked={includeDisabled} onChange={event => onIncludeDisabledChange(event.target.checked)} type="checkbox" />{tx('s.memory.MemoryToolbar.14')}</label>
      <button className="btn btn-secondary" disabled={busy} onClick={onExport} type="button"><Download size={14} />{busy ? tx('s.memory.MemoryToolbar.15') : tx('s.memory.MemoryToolbar.16')}</button>
    </div>
  );
}
