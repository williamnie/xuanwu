import { Loader2, Save } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { assistantApi } from '../api/assistant.js';
import { message } from '../store/toastStore';
import { POLICY_PURPOSES, draftChanged, draftFromPolicy, draftValid, policyPayload, providerSuggestions, resolvedLabel } from './piModelPolicy.js';

/**
 * TD-8 L4：按用途分模型。对话模型就是上方保存的默认模型；分拣、记忆整理、简报、通知改写可单独指定，留空跟随对话模型。
 * 保存只改玄武自己的设置（`pi.model_policy`），不写任何 Pi 配置文件。
 */
export function ModelPolicySettings({ state }) {
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState(() => draftFromPolicy(null));
  const [saving, setSaving] = useState(false);
  const chatKey = `${state.form.modelProvider}/${state.form.modelId}/${state.saving}`;

  const load = useCallback(async (keepDraft) => {
    try {
      const next = await assistantApi.getPiModelPolicy();
      setView(next);
      setDraft((current) => (keepDraft ? current : draftFromPolicy(next?.stored)));
    } catch (err) {
      message.error(err.message || '读取按用途分模型设置失败');
    }
  }, []);

  // 对话模型在上方保存后会变：重新读生效结果，已有的未保存草稿保留。
  useEffect(() => { void load(view !== null); }, [chatKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return <p className="model-policy-empty"><Loader2 size={13} className="spin-animation" /> 正在读取…</p>;
  const chat = view.policy?.chat || null;
  const dirty = draftChanged(draft, view.stored);
  const valid = draftValid(draft);
  const suggestions = providerSuggestions(state.providers, state.oauthProviders, chat);
  const update = (purpose, patch) => setDraft((current) => ({ ...current, [purpose]: { ...current[purpose], ...patch } }));
  const save = async () => {
    setSaving(true);
    try {
      const next = await assistantApi.updatePiModelPolicy(policyPayload(chat, draft));
      setView(next);
      setDraft(draftFromPolicy(next?.stored));
      message.success('按用途分模型已保存');
    } catch (err) {
      message.error(err.message || '保存按用途分模型失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="model-policy-settings">
      <div className="model-policy-row model-policy-chat">
        <span className="ds-mono-label">CHAT</span>
        <div><strong>对话</strong><small>{chat ? `${chat.provider} / ${chat.model}` : '还没有默认模型'} · 在上方“连接助手模型”里修改</small></div>
      </div>
      {POLICY_PURPOSES.map((purpose) => (
        <PolicyRow
          draft={draft[purpose.id]}
          key={purpose.id}
          purpose={purpose}
          resolved={view.resolved?.[purpose.id]}
          update={(patch) => update(purpose.id, patch)}
        />
      ))}
      <datalist id="model-policy-providers">
        {suggestions.map((id) => <option key={id} value={id} />)}
      </datalist>
      <footer className="model-policy-actions">
        <span>{chat ? '未单独指定的用途跟随对话模型。只改玄武的设置，不写回 Pi。' : '先在上方保存一个默认模型。'}</span>
        <button className="btn btn-secondary" disabled={!chat || !dirty || !valid || saving} onClick={save} type="button">
          {saving ? <Loader2 size={14} className="spin-animation" /> : <Save size={14} />} 保存用途模型
        </button>
      </footer>
    </div>
  );
}

function PolicyRow({ draft, purpose, resolved, update }) {
  return (
    <div className="model-policy-row">
      <span className="ds-mono-label">{purpose.label}</span>
      <div>
        <strong>{purpose.name}</strong>
        <small>{purpose.hint} 当前：{resolvedLabel(resolved)}</small>
      </div>
      <div className="model-policy-controls">
        <select aria-label={`${purpose.name}模型`} className="form-control" onChange={(event) => update({ custom: event.target.value === 'custom' })} value={draft.custom ? 'custom' : 'follow'}>
          <option value="follow">跟随对话模型</option>
          <option value="custom">单独指定</option>
        </select>
        {draft.custom ? (
          <>
            <input aria-label={`${purpose.name}服务商`} className="form-control" list="model-policy-providers" onChange={(event) => update({ provider: event.target.value })} placeholder="服务商，如 anthropic" value={draft.provider} />
            <input aria-label={`${purpose.name}模型 ID`} className="form-control" onChange={(event) => update({ model: event.target.value })} placeholder="模型 ID" value={draft.model} />
          </>
        ) : null}
      </div>
    </div>
  );
}
