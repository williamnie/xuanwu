import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, KeyRound, MessageCircle, ScanSearch, TestTube2 } from 'lucide-react';
import { connectorsApi } from '../api/connectors.js';
import { PanelLoader } from '../components/TurtleLoader';
import { message } from '../store/toastStore';
import TelegramProjectMappings from './TelegramProjectMappings.jsx';
import './FeishuSettingsPanel.css';
import './TelegramSettingsPanel.css';
import { tx } from '../i18n/tx.js';

const DEFAULT_FORM = {
  allowed_chat_ids: '',
  allowed_user_ids: '',
  bot_token: '',
  default_chat_id: '',
  enabled: false,
  get_me_cache_ttl_seconds: 300,
  poll_timeout_seconds: 25,
  project_mappings: '',
};

export default function TelegramSettingsPanel() {
  const state = useTelegramSettings();
  return (
    <section className="glass-card feishu-settings" id="telegram-connection-settings">
      <div className="feishu-settings__header">
        <div>
          <h2 className="feishu-settings__heading"><Bot aria-hidden="true" size={16} color="var(--primary)" /> Telegram Bot</h2>
          <p className="feishu-settings__description">{tx('s.TelegramSettingsPanel.1')}</p>
        </div>
        <span className="feishu-settings__status">
          <span className={`status-dot feishu-settings__status-dot ${state.remote?.status === 'configured' ? 'active' : 'idle'}`} />
          {state.remote?.status || 'disabled'}
        </span>
      </div>
      {state.error && <div className="feishu-settings__error" role="alert">{state.error}</div>}
      {state.loading ? <PanelLoader label={tx('s.TelegramSettingsPanel.2')} /> : <TelegramForm state={state} />}
    </section>
  );
}

function useTelegramSettings() {
  const [error, setError] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState(null);
  const [form, setForm] = useState(DEFAULT_FORM);
  const [loading, setLoading] = useState(true);
  const [remote, setRemote] = useState(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      const data = await connectorsApi.getTelegramSettings();
      setRemote(data);
      setForm(formFromRemote(data));
      setError('');
    } catch (loadError) {
      setRemote(null);
      setError(tx('s.TelegramSettingsPanel.4', { value: loadError.message || tx('s.TelegramSettingsPanel.3') }));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);
  return {
    discovering, discovery, error, form, loading, remote, saving, testing,
    chooseSource: source => chooseSource(source, { setDiscovery, setForm }),
    discover: () => discoverSource({ form, remote, setDiscovering, setDiscovery, setError, setForm }),
    save: event => save(event, { form, setError, setForm, setRemote, setSaving }),
    test: () => testConnection({ setError, setTesting }),
    update: (key, value) => setForm(current => ({ ...current, [key]: value })),
  };
}

function TelegramForm({ state }) {
  const missing = telegramMissingRequired(state.remote);
  const configuredLabel = state.remote?.enabled
    ? tx('s.TelegramSettingsPanel.5')
    : tx('s.TelegramSettingsPanel.6');
  const canDiscover = Boolean(state.form.bot_token.trim() || state.remote?.bot_token_configured);
  return (
    <form className="feishu-settings__form" onSubmit={state.save}>
      <div className="telegram-onboarding">
        <div className="telegram-onboarding__title"><KeyRound aria-hidden="true" size={15} /> {tx('s.TelegramSettingsPanel.7')}</div>
        <ol className="telegram-onboarding__steps">
          <li><span>1</span><strong>{tx('s.TelegramSettingsPanel.8')}</strong><small>{tx('s.TelegramSettingsPanel.9')}</small></li>
          <li><span>2</span><strong>{tx('s.TelegramSettingsPanel.10')}</strong><small>{tx('s.TelegramSettingsPanel.11')}</small></li>
          <li><span>3</span><strong>{tx('s.TelegramSettingsPanel.12')}</strong><small>{tx('s.TelegramSettingsPanel.13')}</small></li>
        </ol>
      </div>
      <div className="telegram-onboarding__primary-fields">
        <SecretField configured={state.remote?.bot_token_configured} label="Bot Token" value={state.form.bot_token} onChange={value => state.update('bot_token', value)} />
        <label className="form-group feishu-settings__field telegram-enabled-field">
          <span className="ds-mono-label">{tx('s.TelegramSettingsPanel.14')}</span>
          <input checked={state.form.enabled} onChange={event => state.update('enabled', event.target.checked)} type="checkbox" />
        </label>
      </div>
      <div className="telegram-discovery-toolbar">
        <div>
          <strong>{tx('s.TelegramSettingsPanel.15')}</strong>
          <span>{tx('s.TelegramSettingsPanel.16')}</span>
        </div>
        <button className="btn btn-secondary" disabled={!canDiscover || state.discovering || state.saving} onClick={state.discover} type="button">
          <ScanSearch aria-hidden="true" size={14} />{state.discovering ? tx('s.TelegramSettingsPanel.17') : tx('s.TelegramSettingsPanel.18')}
        </button>
      </div>
      {state.discovery ? <TelegramDiscoveryResult discovery={state.discovery} form={state.form} onChoose={state.chooseSource} /> : null}
      <details className="telegram-advanced">
        <summary>{tx('s.TelegramSettingsPanel.19')} <span>{tx('s.TelegramSettingsPanel.20')}</span></summary>
        <div className="telegram-advanced__body">
          <div className="feishu-settings__field-grid">
            <TextField label="Allowed Chat IDs" value={state.form.allowed_chat_ids} onChange={value => state.update('allowed_chat_ids', value)} placeholder={tx('s.TelegramSettingsPanel.21')} />
            <TextField label="Allowed User IDs" value={state.form.allowed_user_ids} onChange={value => state.update('allowed_user_ids', value)} placeholder={tx('s.TelegramSettingsPanel.21')} />
            <TextField label="Default Chat ID" value={state.form.default_chat_id} onChange={value => state.update('default_chat_id', value)} placeholder={tx('s.TelegramSettingsPanel.21')} />
            <NumberField label="Poll Timeout (1–50s)" max={50} min={1} value={state.form.poll_timeout_seconds} onChange={value => state.update('poll_timeout_seconds', value)} />
            <NumberField label="getMe Cache TTL (30–3600s)" max={3600} min={30} value={state.form.get_me_cache_ttl_seconds} onChange={value => state.update('get_me_cache_ttl_seconds', value)} />
          </div>
          <TelegramProjectMappings value={state.form.project_mappings} onChange={value => state.update('project_mappings', value)} />
          <div className="feishu-settings__hint-copy">{tx('s.TelegramSettingsPanel.22')}<code>{state.remote?.settings_file || 'runner-settings.local.json'}</code></div>
        </div>
      </details>
      <div className="telegram-source-summary" aria-live="polite">
        <MessageCircle aria-hidden="true" size={14} />
        {state.form.allowed_chat_ids && state.form.allowed_user_ids
          ? tx('s.TelegramSettingsPanel.23')
          : tx('s.TelegramSettingsPanel.24')}
      </div>
      <div className="feishu-settings__footer">
        <div className={`feishu-settings__footer-status${missing.length ? ' is-warning' : ''}`}>
          {missing.length ? tx('s.TelegramSettingsPanel.25', { value: missing.join(', ') }) : <><CheckCircle2 aria-hidden="true" size={14} /> {configuredLabel}</>}
        </div>
        <div className="telegram-form-actions">
          <button className="btn btn-secondary" disabled={state.remote?.status !== 'configured' || state.testing || state.saving} onClick={state.test} type="button"><TestTube2 aria-hidden="true" size={14} />{state.testing ? tx('s.TelegramSettingsPanel.26') : tx('s.TelegramSettingsPanel.27')}</button>
          <button className="btn btn-primary" disabled={!state.remote || state.saving} type="submit">{state.saving ? tx('s.TelegramSettingsPanel.28') : tx('s.TelegramSettingsPanel.29')}</button>
        </div>
      </div>
    </form>
  );
}

function TelegramDiscoveryResult({ discovery, form, onChoose }) {
  const username = discovery.bot?.username || '';
  const sources = discovery.sources || [];
  return (
    <div className="telegram-discovery" aria-live="polite">
      <div className="telegram-discovery__bot">
        <CheckCircle2 aria-hidden="true" size={14} />
        <span>{tx('s.TelegramSettingsPanel.30')}{username ? <>{tx('s.TelegramSettingsPanel.31')}<a href={`https://t.me/${username}`} rel="noreferrer" target="_blank">@{username}</a></> : ''}</span>
      </div>
      {sources.length === 0 ? (
        <p>{tx('s.TelegramSettingsPanel.32')} <code>/start</code>{tx('s.TelegramSettingsPanel.33')}</p>
      ) : (
        <div className="telegram-discovery__sources">
          <span className="telegram-discovery__label">{tx('s.TelegramSettingsPanel.34')}</span>
          {sources.map(source => {
            const selected = source.chat_id === form.default_chat_id && commaValues(form.allowed_user_ids).includes(source.user_id);
            return (
              <button className={`telegram-source${selected ? ' is-selected' : ''}`} key={`${source.chat_id}:${source.user_id}`} onClick={() => onChoose(source)} type="button">
                <span><strong>{source.chat_title || source.user_display_name || source.user_username || tx('s.TelegramSettingsPanel.35')}</strong><small>{sourceKind(source.chat_type)} · Chat {source.chat_id} · User {source.user_id}</small></span>
                <span>{selected ? tx('s.TelegramSettingsPanel.36') : tx('s.TelegramSettingsPanel.37')}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function telegramMissingRequired(remote) {
  if (!remote) return [tx('s.TelegramSettingsPanel.38')];
  return [
    !remote.bot_token_configured ? 'Bot Token' : '',
    !(remote.allowed_chat_ids || []).length ? tx('s.TelegramSettingsPanel.39') : '',
    !(remote.allowed_user_ids || []).length ? tx('s.TelegramSettingsPanel.40') : '',
  ].filter(Boolean);
}

function TextField({ label, onChange, placeholder, value }) {
  return <label className="form-group feishu-settings__field"><span className="ds-mono-label">{label}</span><input className="form-control" value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} /></label>;
}

function NumberField({ label, max, min, onChange, value }) {
  return <label className="form-group feishu-settings__field"><span className="ds-mono-label">{label}</span><input className="form-control" max={max} min={min} type="number" value={value} onChange={event => onChange(Number(event.target.value))} /></label>;
}

function SecretField({ configured, label, onChange, value }) {
  return <label className="form-group feishu-settings__field"><span className="ds-mono-label">{label}</span><input className="form-control" type="password" value={value} onChange={event => onChange(event.target.value)} placeholder={configured ? tx('s.TelegramSettingsPanel.41') : tx('s.TelegramSettingsPanel.42')} /></label>;
}

async function discoverSource(state) {
  if (!state.form.bot_token.trim() && !state.remote?.bot_token_configured) {
    state.setError(tx('s.TelegramSettingsPanel.43'));
    return;
  }
  state.setDiscovering(true);
  state.setError('');
  try {
    const result = await connectorsApi.discoverTelegramSource(state.form.bot_token.trim());
    const sources = result.sources || [];
    state.setDiscovery(result);
    if (sources.length === 1) {
      const source = sources[0];
      state.setForm(current => formWithSource(current, source));
      state.setDiscovery(current => ({ ...current, selected_key: `${source.chat_id}:${source.user_id}` }));
      message.success(tx('s.TelegramSettingsPanel.44'));
    } else if (sources.length === 0) {
      message.info(tx('s.TelegramSettingsPanel.45'));
    } else {
      message.info(tx('s.TelegramSettingsPanel.46'));
    }
  } catch (error) {
    state.setError(error.message || tx('s.TelegramSettingsPanel.47'));
  } finally {
    state.setDiscovering(false);
  }
}

function chooseSource(source, state) {
  state.setForm(current => formWithSource(current, source));
  state.setDiscovery(current => current ? ({ ...current, selected_key: `${source.chat_id}:${source.user_id}` }) : current);
  message.success(tx('s.TelegramSettingsPanel.48'));
}

function formWithSource(form, source) {
  return {
    ...form,
    allowed_chat_ids: mergeCommaValue(form.allowed_chat_ids, source.chat_id),
    allowed_user_ids: mergeCommaValue(form.allowed_user_ids, source.user_id),
    default_chat_id: source.chat_id,
    enabled: true,
  };
}

function mergeCommaValue(current, value) {
  return [...new Set([...commaValues(current), value].filter(Boolean))].join(', ');
}

function commaValues(value) {
  return String(value || '').split(',').map(item => item.trim()).filter(Boolean);
}

function sourceKind(value) {
  if (value === 'private' || value === 'direct') return tx('s.TelegramSettingsPanel.49');
  if (value === 'group' || value === 'supergroup') return tx('s.TelegramSettingsPanel.50');
  if (value === 'channel') return tx('s.TelegramSettingsPanel.51');
  return tx('s.TelegramSettingsPanel.52');
}

async function save(event, state) {
  event.preventDefault();
  state.setSaving(true);
  state.setError('');
  try {
    const data = await connectorsApi.updateTelegramSettings(state.form);
    state.setRemote(data);
    state.setForm(formFromRemote(data));
    message.success(tx('s.TelegramSettingsPanel.53'));
  } catch (error) {
    state.setError(error.message || tx('s.TelegramSettingsPanel.54'));
  } finally {
    state.setSaving(false);
  }
}

async function testConnection(state) {
  state.setTesting(true);
  state.setError('');
  try {
    const result = await connectorsApi.testTelegramConnection();
    if (!result.ok) throw new Error(tx('s.TelegramSettingsPanel.55'));
    message.success(tx('s.TelegramSettingsPanel.57', { value: result.bot?.username ? tx('s.TelegramSettingsPanel.56', { username: result.bot.username }) : '' }));
  } catch (error) {
    state.setError(error.message || tx('s.TelegramSettingsPanel.58'));
  } finally {
    state.setTesting(false);
  }
}

function formFromRemote(data) {
  return {
    ...DEFAULT_FORM,
    allowed_chat_ids: (data?.allowed_chat_ids || []).join(', '),
    allowed_user_ids: (data?.allowed_user_ids || []).join(', '),
    default_chat_id: data?.default_chat_id || '',
    enabled: Boolean(data?.enabled),
    get_me_cache_ttl_seconds: data?.get_me_cache_ttl_seconds || 300,
    poll_timeout_seconds: data?.poll_timeout_seconds || 25,
    project_mappings: data?.project_mappings || '',
  };
}
