import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, Save, SlidersHorizontal, X } from 'lucide-react';
import { autonomyRulesApi } from '../../api/sourcePlugins.js';
import { message } from '../../store/toastStore.js';
import {
  actionLabel, autoRuleCount, autonomyRuleRows, lastRunText, replaceRule, RULE_MODE_OPTIONS, ruleScopeText, ruleTitle,
  settingsDirty, settingsDraft, settingsPayload, STANDING_MODE_OPTIONS, timeText,
} from './autonomyRulesModel.js';
import './AutonomyRules.css';
import { tx } from '../../i18n/tx.js';

// TD-5 第 7 节：设置 · 高级 · 安全与权限 · 放权规则（TD-3）。
// 顶部总开关、每日上限、"全部改回问我"（danger，二次确认）；表格逐条改模式。本区块不放主色按钮。
export default function AutonomyRulesPanel() {
  const [rules, setRules] = useState([]);
  const [standing, setStanding] = useState([]);
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState(settingsDraft(null));
  const [state, setState] = useState({ loading: true, error: '', busy: '' });
  const [confirmingReset, setConfirmingReset] = useState(false);

  const load = useCallback(async () => {
    setState(previous => ({ ...previous, loading: true }));
    try {
      const [list, current, told] = await Promise.all([autonomyRulesApi.list(), autonomyRulesApi.getSettings(), autonomyRulesApi.listStanding()]);
      setStanding(Array.isArray(told) ? told : []);
      setRules(Array.isArray(list) ? list : []);
      setSettings(current);
      setDraft(settingsDraft(current));
      setState(previous => ({ ...previous, loading: false, error: '' }));
    } catch (error) {
      setState(previous => ({ ...previous, loading: false, error: error.message || tx('s.autonomy.AutonomyRulesPanel.1') }));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const busyWith = async (busy, work) => {
    if (state.busy) return;
    setState(previous => ({ ...previous, busy }));
    try { await work(); } catch (error) { message.error(error.message || tx('s.autonomy.AutonomyRulesPanel.2')); } finally {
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
      message.success(tx('s.autonomy.AutonomyRulesPanel.3'));
    });
  };
  const changeMode = (rule, mode) => busyWith(`rule:${rule.id}`, async () => {
    const result = await autonomyRulesApi.setMode(rule.id, mode);
    setRules(current => replaceRule(current, result?.rule ? { ...rule, ...result.rule } : result?.rule));
    message.success(tx('s.autonomy.AutonomyRulesPanel.4', { ruleTitle: ruleTitle(rule), value: RULE_MODE_OPTIONS.find(([value]) => value === mode)?.[1] || mode }));
  });
  const changeStanding = (item, mode) => busyWith(`standing:${item.id}`, async () => {
    const next = mode ? await autonomyRulesApi.setStandingMode(item.id, mode) : await autonomyRulesApi.revokeStanding(item.id);
    setStanding(current => mode ? current.map(entry => (entry.id === item.id ? next : entry)) : current.filter(entry => entry.id !== item.id));
    message.success(next.text);
  });
  const resetAll = () => busyWith('reset', async () => {
    const result = await autonomyRulesApi.resetAll();
    setConfirmingReset(false);
    message.success(tx('s.autonomy.AutonomyRulesPanel.5', { value: result?.reset ?? 0 }));
    await load();
  });

  return (
    <section className="settings-matrix-block autonomy-rules" aria-busy={state.loading}>
      <div className="autonomy-rules-head">
        <div className="settings-block-title"><SlidersHorizontal size={14} /> {tx('s.autonomy.AutonomyRulesPanel.6')}</div>
        <button aria-label={tx('s.autonomy.AutonomyRulesPanel.7')} className="btn btn-secondary" disabled={state.loading} onClick={load} type="button">
          <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />{tx('s.autonomy.AutonomyRulesPanel.8')}</button>
      </div>
      <p className="autonomy-rules-copy">{tx('s.autonomy.AutonomyRulesPanel.9')}</p>
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}
      <AutonomySettingsBar
        autoCount={autoRuleCount(rules) + autoRuleCount(standing)}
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
      <StandingInstructions busy={state.busy} items={standing} onModeChange={changeStanding} onRevoke={item => changeStanding(item, '')} />
      <AutonomyRulesTable busy={state.busy} loading={state.loading} onModeChange={changeMode} rules={rules} />
    </section>
  );
}

export function StandingInstructions({ items = [], busy = '', onModeChange, onRevoke }) {
  return (
    <div className="autonomy-standing">
      <div className="settings-block-title">{tx('s.autonomy.standing.title')}</div>
      <p className="autonomy-rules-copy">{tx('s.autonomy.standing.copy')}</p>
      {items.map(item => (
        <div className="autonomy-standing-row" data-mode={item.mode} key={item.id}>
          <div className="autonomy-rules-action">
            <strong>{item.text}</strong>
            <span>{item.last_used_at ? tx('s.autonomy.standing.used', { count: item.uses, time: timeText(item.last_used_at) }) : tx('s.autonomy.standing.unused')}</span>
          </div>
          <select aria-label={tx('s.autonomy.standing.mode', { who: item.person_name })} className="form-control" disabled={Boolean(busy)} onChange={event => onModeChange(item, event.target.value)} value={item.mode}>
            {STANDING_MODE_OPTIONS.map(([value, label]) => <option disabled={value !== 'ignore' && !item.action_label} key={value} value={value}>{label}</option>)}
          </select>
          <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onRevoke(item)} type="button"><X size={14} />{tx('s.autonomy.standing.revoke')}</button>
        </div>
      ))}
    </div>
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
          <span>{tx('s.autonomy.AutonomyRulesPanel.10')}</span>
        </label>
        <label className="autonomy-rules-switch">
          <input checked={draft.daily_cap === 'unlimited'} disabled={!ready || Boolean(busy)} onChange={event => onChange({ daily_cap: event.target.checked ? 'unlimited' : '30' })} type="checkbox" />
          <span>{tx('s.autonomy.AutonomyRulesPanel.11')}</span>
        </label>
        <label className="autonomy-rules-cap">
          <span className="ds-mono-label">DAILY CAP</span>
          <input aria-label={tx('s.autonomy.AutonomyRulesPanel.12')} className="form-control" disabled={!ready || Boolean(busy) || draft.daily_cap === 'unlimited'} inputMode="numeric" max={1000} min={0} onChange={event => onChange({ daily_cap: event.target.value })} type="number" value={draft.daily_cap === 'unlimited' ? '' : draft.daily_cap} />
        </label>
        <button className="btn btn-secondary" disabled={!ready || !dirty || Boolean(busy)} onClick={onSave} type="button">
          <Save size={14} />{busy === 'settings' ? tx('s.autonomy.AutonomyRulesPanel.13') : tx('s.autonomy.AutonomyRulesPanel.14')}
        </button>
      </div>
      <button className="btn btn-secondary is-danger" disabled={!ready || Boolean(busy) || autoCount === 0} onClick={onRequestReset} type="button">
        <RotateCcw size={14} />{tx('s.autonomy.AutonomyRulesPanel.15')}</button>
      {confirmingReset ? (
        <div aria-labelledby="autonomy-reset-confirm-title" className="autonomy-rules-confirm" role="alertdialog">
          <span id="autonomy-reset-confirm-title">{tx('s.autonomy.AutonomyRulesPanel.16', { autoCount })}</span>
          <div>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onCancelReset} type="button">{tx('s.autonomy.AutonomyRulesPanel.17')}</button>
            <button className="btn btn-secondary is-danger" disabled={Boolean(busy)} onClick={onConfirmReset} type="button">
              <RotateCcw size={14} />{busy === 'reset' ? tx('s.autonomy.AutonomyRulesPanel.18') : tx('s.autonomy.AutonomyRulesPanel.19')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AutonomyRulesTable({ rules = [], loading = false, busy = '', onModeChange }) {
  if (loading && rules.length === 0) return <p className="autonomy-rules-copy"><RefreshCw className="is-spinning" size={14} />{tx('s.autonomy.AutonomyRulesPanel.20')}</p>;
  if (rules.length === 0) return <div className="settings-empty-state">{tx('s.autonomy.AutonomyRulesPanel.21')}</div>;
  return (
    <div className="settings-permission-table autonomy-rules-table" role="table" aria-label={tx('s.autonomy.AutonomyRulesPanel.6')}>
      <div className="settings-permission-row settings-permission-header" role="row">
        {[tx('s.autonomy.AutonomyRulesPanel.22'), tx('s.autonomy.AutonomyRulesPanel.23'), tx('s.autonomy.AutonomyRulesPanel.24'), tx('s.autonomy.AutonomyRulesPanel.25'), tx('s.autonomy.AutonomyRulesPanel.26'), tx('s.autonomy.AutonomyRulesPanel.27'), tx('s.autonomy.AutonomyRulesPanel.28')].map(label => <span key={label} role="columnheader">{label}</span>)}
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
            {rule.self_start_calibration?.scores?.length ? <small className="ds-mono-label">
              {tx('s.autonomy.AutonomyRulesPanel.calibration', {
                scores: rule.self_start_calibration.scores.join(' / '),
                rate: Math.round(rule.self_start_calibration.approved_rate * 100),
              })}
            </small> : null}
          </span>
          <span role="cell">
            <select aria-label={tx('s.autonomy.AutonomyRulesPanel.29', { ruleTitle: ruleTitle(rule), actionLabel: actionLabel(rule.action_type) })} className="form-control" disabled={Boolean(busy)} onChange={event => onModeChange(rule, event.target.value)} value={rule.mode}>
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
