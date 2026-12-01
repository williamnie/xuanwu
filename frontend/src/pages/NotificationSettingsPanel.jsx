import { assistantApi } from '../api/assistant.js';
import { connectorsApi } from '../api/connectors.js';
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Save, ShieldAlert } from 'lucide-react';
import { message } from '../store/toastStore';
import { PanelLoader } from '../components/TurtleLoader';
import { buildNotificationPreferencePayload, notificationModeChoice, notificationModeValue } from './settingsProductModels.js';
import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

const NOTIFY_OPTIONS = [
  ['needs_user', tx('s.NotificationSettingsPanel.1')],
  ['budget_exhausted', tx('s.NotificationSettingsPanel.2')],
  ['unsafe_or_external', tx('s.NotificationSettingsPanel.3')],
  ['actionable', tx('s.NotificationSettingsPanel.4')],
  ['warning', tx('s.NotificationSettingsPanel.5')],
  ['info', tx('s.NotificationSettingsPanel.6')],
];

export default function NotificationSettingsPanel() {
  const state = useNotificationSettings();
  return (
    <section className="glass-card settings-notification-panel">
      <NotificationHeader loading={state.loading} onRefresh={state.load} />
      {state.error && <div className="settings-inline-error" role="alert">{state.error}</div>}
      {state.loading && state.preferences.length === 0
        ? <PanelLoader label={tx('s.NotificationSettingsPanel.7')} />
        : <NotificationForm state={state} />}
      <ActivePreference disabling={state.disabling} onDisable={state.disable} preferences={state.preferences} />
    </section>
  );
}

function useNotificationSettings() {
  const [error, setError] = useState('');
  const [form, setForm] = useState(defaultNotificationForm);
  const [loading, setLoading] = useState(true);
  const [preferences, setPreferences] = useState([]);
  const [saving, setSaving] = useState(false);
  const [disabling, setDisabling] = useState('');
  const [connectors, setConnectors] = useState([]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [data, connectorData] = await Promise.all([
        assistantApi.getPiGuardianPreferences({ scope: 'global' }),
        connectorsApi.getPiConnectors(),
      ]);
      const next = Array.isArray(data) ? data : [];
      setPreferences(next);
      setConnectors(connectorData?.connectors || []);
      setForm(formFromPreference(next.find(item => item.status === 'active')));
      setError('');
    } catch (loadError) {
      setError(loadError.message || tx('s.NotificationSettingsPanel.8'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const updateField = (field, value) => setForm(current => ({ ...current, [field]: value }));
  const toggleNotifyOn = token => setForm(current => ({
    ...current,
    notifyOn: current.notifyOn.includes(token) ? current.notifyOn.filter(item => item !== token) : [...current.notifyOn, token],
  }));
  return {
    disable: preference => disablePreference(preference, load, setDisabling, setError),
    disabling,
    connectors,
    error,
    form,
    load,
    loading,
    preferences,
    save: event => savePreference(event, form, load, setError, setSaving),
    saving,
    toggleNotifyOn,
    updateField,
  };
}

function NotificationHeader({ loading, onRefresh }) {
  return (
    <div className="settings-product-header">
      <h3>{tx('s.NotificationSettingsPanel.9')}</h3>
      <button aria-label={tx('s.NotificationSettingsPanel.10')} className="btn btn-secondary" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw size={15} className={loading ? 'spin-animation' : ''} />
      </button>
    </div>
  );
}

const MODE_CHOICES = [
  ['timely', tx('s.NotificationSettingsPanel.11'), tx('s.NotificationSettingsPanel.12')],
  ['digest', tx('s.NotificationSettingsPanel.13'), tx('s.NotificationSettingsPanel.14')],
  ['quiet', tx('s.NotificationSettingsPanel.15'), tx('s.NotificationSettingsPanel.16')],
];

function NotificationForm({ state }) {
  const choice = notificationModeChoice(state.form.mode);
  const choose = (next, includeProgress = state.form.mode === 'verbose') => {
    state.updateField('mode', notificationModeValue(next, { currentMode: state.form.mode, includeProgress }));
  };
  return (
    <form className="settings-notification-form" onSubmit={state.save}>
      <div className="settings-notification-grid">
        <fieldset className="settings-notification-modes">
          <legend>{tx('s.NotificationSettingsPanel.17')}</legend>
          {MODE_CHOICES.map(([id, title, hint]) => (
            <div className="settings-notification-mode" key={id}>
              <label>
                <input checked={choice === id} name="notification-mode" onChange={() => choose(id)} type="radio" />
                <span><strong>{title}</strong><small>{hint}</small></span>
              </label>
              {id === 'timely' && choice === 'timely' ? (
                <label className="settings-notification-progress">
                  <input checked={state.form.mode === 'verbose'} onChange={event => choose('timely', event.target.checked)} type="checkbox" />{tx('s.NotificationSettingsPanel.18')}</label>
              ) : null}
            </div>
          ))}
          {choice === 'legacy' ? <p className="settings-notification-legacy">{tx('s.NotificationSettingsPanel.19')}{state.form.mode}{tx('s.NotificationSettingsPanel.20')}</p> : null}
        </fieldset>
        <NotificationChannels connectors={state.connectors} />
      </div>
      <details className="settings-notify-more">
        <summary>{tx('s.NotificationSettingsPanel.21')}</summary>
        <fieldset className="settings-notify-options">
          <legend>{tx('s.NotificationSettingsPanel.22')}</legend>
          {NOTIFY_OPTIONS.map(([token, label]) => (
            <label key={token}>
              <input checked={state.form.notifyOn.includes(token)} onChange={() => state.toggleNotifyOn(token)} type="checkbox" />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      </details>
      <div className="settings-notification-safety"><ShieldAlert size={15} /> {tx('s.NotificationSettingsPanel.23')}</div>
      <button className="btn btn-primary" disabled={state.saving} type="submit"><Save size={15} />{state.saving ? tx('s.NotificationSettingsPanel.24') : tx('s.NotificationSettingsPanel.25')}</button>
    </form>
  );
}

function NotificationChannels({ connectors }) {
  const channels = ['feishu', 'telegram'].map(id => connectors.find(connector => connector.id === id) || { id, status: 'disabled' });
  return (
    <div className="settings-channel-picker">
      <span>{tx('s.NotificationSettingsPanel.26')}</span>
      <label><CheckCircle2 size={15} color="var(--success)" /> {tx('s.NotificationSettingsPanel.27')} <small>{tx('s.NotificationSettingsPanel.28')}</small></label>
      {channels.map(channel => {
        const ready = channel.status === 'configured';
        return <label key={channel.id}>
          <span className={`status-dot ${ready ? 'active' : 'idle'}`} />
          {channel.id === 'feishu' ? tx('s.NotificationSettingsPanel.29') : 'Telegram'} <small>{ready ? tx('s.NotificationSettingsPanel.30') : tx('s.NotificationSettingsPanel.31')}</small>
        </label>;
      })}
    </div>
  );
}

// 只显示当前生效的自定义设置，并保留“停用（恢复默认）”；历史版本列表不再展示。
function ActivePreference({ disabling, onDisable, preferences }) {
  const active = preferences.find(item => item.status === 'active');
  if (!active) return <div className="settings-empty-state">{tx('s.NotificationSettingsPanel.32')}</div>;
  return (
    <div className="settings-preference-row">
      <div>
        <strong>{tx('s.NotificationSettingsPanel.33')}</strong>
        <span>{tx('s.NotificationSettingsPanel.34')}{channelText(active)} {tx('s.NotificationSettingsPanel.35')} {formatTime(active.updated_at)}{active.admin_enforced ? tx('s.NotificationSettingsPanel.36') : ''}</span>
      </div>
      {!active.admin_enforced && (
        <button className="btn btn-secondary" disabled={disabling === active.id} onClick={() => onDisable(active)} type="button">
          {disabling === active.id ? tx('s.NotificationSettingsPanel.37') : tx('s.NotificationSettingsPanel.38')}
        </button>
      )}
    </div>
  );
}

async function savePreference(event, form, load, setError, setSaving) {
  event.preventDefault();
  setSaving(true);
  try {
    await assistantApi.createPiGuardianPreference(buildNotificationPreferencePayload(form));
    message.success(tx('s.NotificationSettingsPanel.39'));
    setError('');
    await load();
  } catch (error) {
    setError(error.message || tx('s.NotificationSettingsPanel.40'));
  } finally {
    setSaving(false);
  }
}

async function disablePreference(preference, load, setDisabling, setError) {
  setDisabling(preference.id);
  try {
    await assistantApi.disablePiGuardianPreference(preference.id);
    message.success(tx('s.NotificationSettingsPanel.41'));
    setError('');
    await load();
  } catch (error) {
    setError(error.message || tx('s.NotificationSettingsPanel.42'));
  } finally {
    setDisabling('');
  }
}

function defaultNotificationForm() {
  return { digestPolicy: {}, mode: 'normal', notifyOn: [] };
}

function formFromPreference(preference) {
  if (!preference) return defaultNotificationForm();
  return {
    digestPolicy: preference.digest_policy || {},
    mode: preference.mode || 'normal',
    notifyOn: Array.isArray(preference.notify_on) ? preference.notify_on : [],
  };
}

function channelText(preference) {
  const channels = preference.digest_policy?.channels;
  return Array.isArray(channels) && channels.length > 0 ? channels.join(', ') : tx('s.NotificationSettingsPanel.43');
}

function formatTime(value) {
  if (!value) return tx('s.NotificationSettingsPanel.44');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}
