import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { autonomyRulesApi } from '../../api/sourcePlugins.js';
import { message } from '../../store/toastStore.js';
import {
  actionLabel, autoRuleCount, autonomyRuleRows, lastRunText, replaceRule, RULE_MODE_OPTIONS, ruleScopeText, ruleTitle,
  settingsDirty, settingsDraft, settingsPayload,
} from './autonomyRulesModel.js';
import './AutonomyRules.css';

// TD-5 第 7 节：设置 · 高级 · 安全与权限 · 放权规则（TD-3）。
// 顶部总开关、每日上限、"全部改回问我"（danger，二次确认）；表格逐条改模式。本区块不放主色按钮。
export default function AutonomyRulesPanel() {
  const [rules, setRules] = useState([]);
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState(settingsDraft(null));
  const [state, setState] = useState({ loading: true, error: '', busy: '' });
  const [confirmingReset, setConfirmingReset] = useState(false);

  const load = useCallback(async () => {
    setState(previous => ({ ...previous, loading: true }));
    try {
      const [list, current] = await Promise.all([autonomyRulesApi.list(), autonomyRulesApi.getSettings()]);
      setRules(Array.isArray(list) ? list : []);
      setSettings(current);
      setDraft(settingsDraft(current));
      setState(previous => ({ ...previous, loading: false, error: '' }));
    } catch (error) {
      setState(previous => ({ ...previous, loading: false, error: error.message || '读取放权规则失败' }));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const busyWith = async (busy, work) => {
    if (state.busy) return;
    setState(previous => ({ ...previous, busy }));
    try { await work(); } catch (error) { message.error(error.message || '操作失败'); } finally {
      setState(previous => ({ ...previous, busy: '' }));
    }
  };
  const saveSettings = () => {
    const checked = settingsPayload(draft);
    if (checked.error) { message.error(checked.error); return; }
    void busyWith('settings', async () => {
      const next = await autonomyRulesApi.saveSettings(checked.payload);
      setSettings(next);
      setDraft(settingsDraft(next));
      message.success('放权设置已保存');
    });
  };
  const changeMode = (rule, mode) => busyWith(`rule:${rule.id}`, async () => {
    const result = await autonomyRulesApi.setMode(rule.id, mode);
    setRules(current => replaceRule(current, result?.rule));
    message.success(`${ruleTitle(rule)}：已改为${RULE_MODE_OPTIONS.find(([value]) => value === mode)?.[1] || mode}`);
  });
  const resetAll = () => busyWith('reset', async () => {
    const result = await autonomyRulesApi.resetAll();
    setConfirmingReset(false);
    message.success(`已把 ${result?.reset ?? 0} 条规则改回问我`);
    await load();
  });

  return (
    <section className="settings-matrix-block autonomy-rules" aria-busy={state.loading}>
      <div className="autonomy-rules-head">
        <div className="settings-block-title"><SlidersHorizontal size={14} /> 放权规则</div>
        <button aria-label="刷新放权规则" className="btn btn-secondary" disabled={state.loading} onClick={load} type="button">
          <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />刷新
        </button>
      </div>
      <p className="autonomy-rules-copy">消息来源引起的动作按这里决定问你、自动执行还是禁止。代回复固定问你；敏感内容、高风险、超出每日上限时也一律问你。</p>
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}
      <AutonomySettingsBar
        autoCount={autoRuleCount(rules)}
        busy={state.busy}
        confirmingReset={confirmingReset}
        dirty={settingsDirty(draft, settings)}
        draft={draft}
        onCancelReset={() => setConfirmingReset(false)}
        onChange={patch => setDraft(current => ({ ...current, ...patch }))}
        onConfirmReset={resetAll}
        onRequestReset={() => setConfirmingReset(true)}
        onSave={saveSettings}
        ready={Boolean(settings)}
      />
      <AutonomyRulesTable busy={state.busy} loading={state.loading} onModeChange={changeMode} rules={rules} />
    </section>
  );
}

export function AutonomySettingsBar({
  draft, ready, dirty, busy = '', autoCount = 0, confirmingReset = false,
  onChange, onSave, onRequestReset, onCancelReset, onConfirmReset,
}) {
  return (
    <div className="autonomy-rules-settings">
      <div className="autonomy-rules-fields">
        <label className="autonomy-rules-switch">
          <input checked={Boolean(draft.enabled)} disabled={!ready || Boolean(busy)} onChange={event => onChange({ enabled: event.target.checked })} type="checkbox" />
          <span>允许按规则自动执行</span>
        </label>
        <label className="autonomy-rules-switch">
          <input checked={draft.daily_cap === 'unlimited'} disabled={!ready || Boolean(busy)} onChange={event => onChange({ daily_cap: event.target.checked ? 'unlimited' : '30' })} type="checkbox" />
          <span>不限</span>
        </label>
        <label className="autonomy-rules-cap">
          <span className="ds-mono-label">DAILY CAP</span>
          <input aria-label="每日自动上限" className="form-control" disabled={!ready || Boolean(busy) || draft.daily_cap === 'unlimited'} inputMode="numeric" max={1000} min={0} onChange={event => onChange({ daily_cap: event.target.value })} type="number" value={draft.daily_cap === 'unlimited' ? '' : draft.daily_cap} />
        </label>
        <button className="btn btn-secondary" disabled={!ready || !dirty || Boolean(busy)} onClick={onSave} type="button">
          <Save size={14} />{busy === 'settings' ? '保存中…' : '保存'}
        </button>
      </div>
      <button className="btn btn-secondary is-danger" disabled={!ready || Boolean(busy) || autoCount === 0} onClick={onRequestReset} type="button">
        <RotateCcw size={14} />全部改回问我
      </button>
      {confirmingReset ? (
        <div aria-labelledby="autonomy-reset-confirm-title" className="autonomy-rules-confirm" role="alertdialog">
          <span id="autonomy-reset-confirm-title">{`把 ${autoCount} 条自动规则全部改回问我？计数保留，之后要重新放开。`}</span>
          <div>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onCancelReset} type="button">取消</button>
            <button className="btn btn-secondary is-danger" disabled={Boolean(busy)} onClick={onConfirmReset} type="button">
              <RotateCcw size={14} />{busy === 'reset' ? '处理中…' : '确认改回'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AutonomyRulesTable({ rules = [], loading = false, busy = '', onModeChange }) {
  if (loading && rules.length === 0) return <p className="autonomy-rules-copy"><RefreshCw className="is-spinning" size={14} />加载放权规则…</p>;
  if (rules.length === 0) return <div className="settings-empty-state">还没有放权规则。在待我处理批准过消息来源的动作后，规则会出现在这里。</div>;
  return (
    <div className="settings-permission-table autonomy-rules-table" role="table" aria-label="放权规则">
      <div className="settings-permission-row settings-permission-header" role="row">
        {['动作', '来源', '范围', '当前模式', '连续批准', '自动次数', '最近一次'].map(label => <span key={label} role="columnheader">{label}</span>)}
      </div>
      {autonomyRuleRows(rules).map(rule => (
        <div className="settings-permission-row" data-mode={rule.mode} key={rule.id} role="row">
          <span className="autonomy-rules-action" role="cell">
            <strong>{actionLabel(rule.action_type)}</strong>
            <small className="ds-mono-label">{rule.action_type}</small>
          </span>
          <span role="cell">{rule.source}</span>
          <span className="autonomy-rules-scope" role="cell">
            <span>{ruleTitle(rule)}</span>
            <small className="ds-mono-label">{ruleScopeText(rule)}</small>
          </span>
          <span role="cell">
            <select aria-label={`${ruleTitle(rule)} ${actionLabel(rule.action_type)} 模式`} className="form-control" disabled={Boolean(busy)} onChange={event => onModeChange(rule, event.target.value)} value={rule.mode}>
              {RULE_MODE_OPTIONS.map(([value, label]) => <option disabled={value === 'auto' && !rule.releasable} key={value} value={value}>{label}</option>)}
            </select>
          </span>
          <span className="autonomy-rules-number" role="cell">{rule.streak ?? 0}</span>
          <span className="autonomy-rules-number" role="cell">{rule.auto_runs ?? 0}</span>
          <span className="autonomy-rules-number" role="cell">{lastRunText(rule)}</span>
        </div>
      ))}
    </div>
  );
}
