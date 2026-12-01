import { RefreshCw, UserCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { selfIdValue } from './sourcePluginsModel.js';
import { tx } from '../../i18n/tx.js';

// 本人 ID 很难自己找：从已收到的消息里按"出现在几个不同单聊里"列出候选，点"就是我"填进字段，保存后生效。
// 只是建议，不会自动写入；没有候选时告诉用户怎么让它出现。
export default function SelfIdPicker({ plugin, setting, value, onChange }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [] });
  const load = useCallback(async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    try {
      const result = await sourcePluginsApi.selfCandidates(plugin.id);
      setState({ loading: false, error: '', candidates: result?.candidates || [] });
    } catch (error) {
      setState({ loading: false, error: error.message || tx('s.source-plugins.SelfIdPicker.1'), candidates: [] });
    }
  }, [plugin.id]);
  useEffect(() => { void load(); }, [load]);
  return <SelfIdPickerView onChange={onChange} onRefresh={load} setting={setting} state={state} value={value} />;
}

function chosen(setting, value, key) {
  return setting.type === 'list' ? (Array.isArray(value) && value.includes(key)) : value === key;
}

export function SelfIdPickerView({ setting, value, state, onChange, onRefresh }) {
  return (
    <div className="source-plugin-self-candidates" aria-label={tx('s.source-plugins.SelfIdPicker.2')}>
      <div className="source-plugin-muted">
        <UserCheck size={14} />{tx('s.source-plugins.SelfIdPicker.3')}<button className="btn btn-secondary" disabled={state.loading} onClick={onRefresh} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />{tx('s.source-plugins.SelfIdPicker.4')}</button>
      </div>
      {state.error ? <small className="source-plugin-field-error">{state.error}</small> : null}
      {!state.loading && !state.error && state.candidates.length === 0 ? (
        <small>{tx('s.source-plugins.SelfIdPicker.5')}</small>
      ) : null}
      {state.candidates.map(candidate => {
        const selected = chosen(setting, value, candidate.sender_key);
        return (
          <div className="source-plugin-notice" key={candidate.sender_key}>
            <span>
              <strong>{candidate.name}</strong>{candidate.likely ? tx('s.source-plugins.SelfIdPicker.6') : ''} {tx('s.source-plugins.SelfIdPicker.7')} {candidate.direct_chats} {tx('s.source-plugins.SelfIdPicker.8')} {candidate.messages} {tx('s.source-plugins.SelfIdPicker.9')}</span>
            <button className="btn btn-secondary" disabled={selected} onClick={() => onChange(selfIdValue(setting, value, candidate.sender_key))} type="button">
              {selected ? tx('s.source-plugins.SelfIdPicker.10') : tx('s.source-plugins.SelfIdPicker.11')}
            </button>
          </div>
        );
      })}
    </div>
  );
}
