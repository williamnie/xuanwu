import { RefreshCw, UserCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { selfIdValue } from './sourcePluginsModel.js';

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
      setState({ loading: false, error: error.message || '读取候选失败', candidates: [] });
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
    <div className="source-plugin-self-candidates" aria-label="本人候选">
      <div className="source-plugin-muted">
        <UserCheck size={14} />自动识别：在多个单聊里都出现的发送方，通常就是你。
        <button className="btn btn-secondary" disabled={state.loading} onClick={onRefresh} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />重新识别</button>
      </div>
      {state.error ? <small className="source-plugin-field-error">{state.error}</small> : null}
      {!state.loading && !state.error && state.candidates.length === 0 ? (
        <small>还认不出来：在钉钉里给两个不同的人各回一条单聊消息，再点"重新识别"。</small>
      ) : null}
      {state.candidates.map(candidate => {
        const selected = chosen(setting, value, candidate.sender_key);
        return (
          <div className="source-plugin-notice" key={candidate.sender_key}>
            <span>
              <strong>{candidate.name}</strong>{candidate.likely ? ' · 推荐' : ''} · 出现在 {candidate.direct_chats} 个单聊、共 {candidate.messages} 条消息
            </span>
            <button className="btn btn-secondary" disabled={selected} onClick={() => onChange(selfIdValue(setting, value, candidate.sender_key))} type="button">
              {selected ? '已选，记得保存' : '就是我'}
            </button>
          </div>
        );
      })}
    </div>
  );
}
