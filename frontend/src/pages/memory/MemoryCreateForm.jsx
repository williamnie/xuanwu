import { Plus } from 'lucide-react';
import { useState } from 'react';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';

// 手动补充一条可复用记忆（authority 由后端记为"我说的"）。提交按钮是本页唯一的主色实底（spec 0.3）。
export function MemoryCreateForm({ onCreated }) {
  const [draft, setDraft] = useState(defaultNewDraft);
  const [busy, setBusy] = useState(false);
  const update = (field, value) => setDraft(current => ({ ...current, [field]: value }));
  const create = async () => {
    setBusy(true);
    try {
      await piMemoryApi.create({ ...draft, disabled: 0 });
      message.success('记忆已添加');
      setDraft(defaultNewDraft());
      onCreated?.();
    } catch (err) {
      message.error(err.message || '添加记忆失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pi-memory-create">
      <span className="pi-memory-label">MANUAL</span>
      <textarea
        aria-label="新记忆正文"
        className="form-control"
        onChange={event => update('content', event.target.value)}
        placeholder="例如：某类故障的根因、修复方式和复验方法"
        rows={3}
        value={draft.content}
      />
      <div className="pi-memory-card__actions">
        <SmallInput label="memory_key" onChange={value => update('memory_key', value)} value={draft.memory_key} />
        <SmallSelect label="kind" onChange={value => update('kind', value)} value={draft.kind} values={MEMORY_KINDS} />
        <SmallInput label="scope" onChange={value => update('scope', value)} value={draft.scope} />
        <SmallInput label="scope_id" onChange={value => update('scope_id', value)} value={draft.scope_id} />
        <button className="btn btn-primary" disabled={busy || !draft.content.trim() || !draft.memory_key.trim()} onClick={create} type="button">
          <Plus size={14} />添加
        </button>
      </div>
    </div>
  );
}

function SmallInput({ label, onChange, value }) {
  return <label className="pi-memory-panel__small-field"><span className="pi-memory-panel__field-label">{label}</span><input className="form-control pi-memory-panel__small-control" value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function SmallSelect({ label, onChange, value, values }) {
  return (
    <label className="pi-memory-panel__small-field">
      <span className="pi-memory-panel__field-label">{label}</span>
      <select className="form-control pi-memory-panel__small-control" value={value} onChange={(event) => onChange(event.target.value)}>
        {values.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
      </select>
    </label>
  );
}

function defaultNewDraft() {
  return {
    citation_id: '', citation_type: 'manual', confidence: 'high', content: '',
    kind: 'resolution', layer: 'long_term', memory_key: '', memory_type: 'project',
    scope: 'project', scope_id: '', source_id: 'settings-memory-form', source_type: 'manual'
  };
}

const MEMORY_KINDS = ['user_preference', 'project_preference', 'decision', 'debugging_pattern', 'resolution', 'workflow', 'constraint'];
