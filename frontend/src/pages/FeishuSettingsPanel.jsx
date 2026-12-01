import { connectorsApi } from '../api/connectors.js';
import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, KeyRound, ScanSearch } from 'lucide-react';
import { PanelLoader } from '../components/TurtleLoader';
import { message } from '../store/toastStore';
import { useI18n } from '../i18n/context.js';
import { appendFeishuSource, feishuSourceChoices, feishuSourceIncluded, feishuUsersEmpty } from './feishuSourceModel.js';
import './FeishuSettingsPanel.css';
import { withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

const DEFAULT_FORM = {
  allowed_chat_ids: '',
  allowed_user_ids: '',
  app_id: '',
  default_chat_id: '',
  default_user_id: '',
  app_secret: '',
  encrypt_key: '',
  project_mappings: '',
  receive_mode: 'websocket',
  verification_token: '',
};

export default function FeishuSettingsPanel() {
  const state = useFeishuSettings();
  return (
    <section className="glass-card feishu-settings" id="feishu-connection-settings">
      <PanelHeader status={state.remote?.status} enabled={state.remote?.enabled} />
      {state.error && <div className="feishu-settings__error">{state.error}</div>}
      <SettingsForm {...state} />
    </section>
  );
}

function useFeishuSettings() {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const [form, setForm] = useState(DEFAULT_FORM);
  const [loading, setLoading] = useState(true);
  const [remote, setRemote] = useState(null);
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState(null);
  const [discoveryError, setDiscoveryError] = useState('');

  const loadSettings = () => loadFeishuSettings(setRemote, setForm, setError, setLoading);
  const updateField = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const handleSubmit = (event) => saveFeishuSettings(event, { form, setError, setForm, setRemote, setSaving });
  const discover = async () => {
    setDiscovering(true);
    setDiscovery(null);
    setDiscoveryError('');
    try {
      setDiscovery(await connectorsApi.discoverFeishuSource());
    } catch (error) {
      setDiscoveryError(error.message || t('feishu.discoveryFailed'));
    } finally {
      setDiscovering(false);
    }
  };
  const chooseSource = (source, choice) => setForm(current => appendFeishuSource(current, source, choice));

  useEffect(() => {
    loadSettings();
  }, []);

  return { error, form, handleSubmit, loading, remote, saving, updateField, discover, discovering, discovery, discoveryError, chooseSource };
}

function PanelHeader({ enabled, status }) {
  return (
    <div className="feishu-settings__header">
      <div>
        <h2 className="feishu-settings__heading">
          <Bot size={16} color="var(--primary)" /> {tx('s.FeishuSettingsPanel.1')}</h2>
        <p className="feishu-settings__description">{tx('s.FeishuSettingsPanel.2')}</p>
      </div>
      <StatusPill enabled={enabled} status={status} />
    </div>
  );
}

function StatusPill({ enabled, status }) {
  const text = enabled ? 'configured' : status || 'disabled';
  return (
    <span className="feishu-settings__status">
      <span className={`status-dot feishu-settings__status-dot ${enabled ? 'active' : 'idle'}`} />
      {text}
    </span>
  );
}

function SettingsForm({ form, loading, remote, saving, updateField, handleSubmit, discover, discovering, discovery, discoveryError, chooseSource }) {
  const { t } = useI18n();
  if (loading) return <PanelLoader label={tx('s.FeishuSettingsPanel.3')} />;
  return (
    <form className="feishu-settings__form" onSubmit={handleSubmit}>
      <FieldGroup title={tx('s.FeishuSettingsPanel.4')} description={tx('s.FeishuSettingsPanel.5')}>
        <div className="feishu-settings__field-grid">
          <TextField label="App ID" value={form.app_id} onChange={(value) => updateField('app_id', value)} placeholder="cli_xxx" />
          <SecretField configured={remote?.app_secret_configured} label="App Secret" value={form.app_secret} onChange={(value) => updateField('app_secret', value)} />
        </div>
      </FieldGroup>
      <FieldGroup title={tx('s.FeishuSettingsPanel.6')} description={tx('s.FeishuSettingsPanel.7')}>
        <ReceiveModeHint callbackPath={remote?.callback_path} receiveMode={form.receive_mode} settingsFile={remote?.settings_file} />
        <ReceiveModeField value={form.receive_mode} onChange={(value) => updateField('receive_mode', value)} />
        <SourceDiscovery {...{ form, remote, saving, discover, discovering, discovery, discoveryError, chooseSource }} />
        <div className="feishu-settings__field-grid">
          <SecretField configured={remote?.verification_token_configured} label="Verification Token" optional value={form.verification_token} onChange={(value) => updateField('verification_token', value)} />
          <SecretField configured={remote?.encrypt_key_configured} label="Encrypt Key" optional value={form.encrypt_key} onChange={(value) => updateField('encrypt_key', value)} />
          <TextField label="Allowed Chat IDs" value={form.allowed_chat_ids} onChange={(value) => updateField('allowed_chat_ids', value)} placeholder="oc_xxx, oc_yyy" />
          <TextField label="Allowed User IDs" value={form.allowed_user_ids} onChange={(value) => updateField('allowed_user_ids', value)} placeholder="ou_xxx, ou_yyy" />
        </div>
        {feishuUsersEmpty(form) ? <p className="feishu-settings__description" role="note">{t('feishu.emptyUsersHint')}</p> : null}
        <TextAreaField label="Project Mappings" value={form.project_mappings} onChange={(value) => updateField('project_mappings', value)} placeholder="chat:oc_xxx=xuanwu,user:ou_xxx=xuanwu" />
      </FieldGroup>
      <FieldGroup title={tx('s.FeishuSettingsPanel.8')} description={tx('s.FeishuSettingsPanel.9')}>
        <div className="feishu-settings__field-grid">
          <TextField label="Default Chat ID" value={form.default_chat_id} onChange={(value) => updateField('default_chat_id', value)} placeholder="oc_xxx" />
          <TextField label="Default User ID" value={form.default_user_id} onChange={(value) => updateField('default_user_id', value)} placeholder="ou_xxx" />
        </div>
      </FieldGroup>
      <Footer remote={remote} saving={saving} />
    </form>
  );
}

function SourceDiscovery({ form, remote, saving, discover, discovering, discovery, discoveryError, chooseSource }) {
  const { language, t } = useI18n();
  return (
    <div className="feishu-discovery">
      <div className="feishu-settings__footer">
        <span className="ds-mono-label">{t('feishu.sources')}</span>
        <button className="btn btn-secondary" disabled={!remote?.enabled || saving || discovering} onClick={discover} type="button">
          <ScanSearch aria-hidden="true" size={14} />{t(discovering ? 'feishu.discovering' : 'feishu.discover')}
        </button>
      </div>
      <p className="feishu-settings__description">{t('feishu.sourceHistory')}</p>
      <p className="feishu-settings__description">{t('feishu.sourceSaveHint')}</p>
      {discoveryError ? <p className="feishu-settings__error" role="alert">{discoveryError}</p> : null}
      <div aria-live="polite" aria-busy={discovering}>
        {discovery?.sources?.length === 0 ? <p className="feishu-settings__description">{t('feishu.noSources')}</p> : null}
        {(discovery?.sources || []).map(source => {
          const kind = source.chat_type === 'direct' ? 'feishu.private' : source.chat_type === 'group' ? 'feishu.group' : 'feishu.unknown';
          return (
            <div className="feishu-discovery__source" key={`${source.chat_id}:${source.user_id}`}>
              <span className="feishu-discovery__details">
                <span className="ds-mono-label">{t(kind)}</span>
                <span><span className="ds-mono-label">{t('feishu.userId')}</span> <code>{source.user_id}</code></span>
                <span><span className="ds-mono-label">{t('feishu.chatId')}</span> <code>{source.chat_id}</code></span>
                <span><span className="ds-mono-label">{t('feishu.lastReceived')}</span> <time dateTime={source.observed_at}>{source.observed_at ? new Date(source.observed_at).toLocaleString(language, withAppTimeZone()) : '—'}</time></span>
              </span>
              <div className="feishu-discovery__choices">
                {feishuSourceChoices(source).map(choice => {
                  const included = feishuSourceIncluded(form, source, choice);
                  const label = choice === 'direct' ? 'feishu.sourceAdd' : choice === 'user' ? 'feishu.allowUser' : 'feishu.allowGroup';
                  return (
                    <label className="feishu-discovery__choice" key={choice}>
                      <input checked={included} disabled={included || saving || discovering} onChange={event => { if (event.target.checked) chooseSource(source, choice); }} type="checkbox" />
                      <span>
                        <span className="ds-mono-label">{t(label)}{included ? ` · ${t('feishu.sourceAdded')}` : ''}</span>
                        {choice === 'chat' ? <span className="feishu-discovery__scope feishu-settings__description">{t('feishu.groupScopeHint')}</span> : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FieldGroup({ children, description, title }) {
  return <fieldset className="feishu-settings__group"><legend className="settings-subsection-title">{title}</legend><p className="feishu-settings__description">{description}</p>{children}</fieldset>;
}

function ReceiveModeHint({ callbackPath, receiveMode, settingsFile }) {
  const isCallback = receiveMode === 'callback';
  return (
    <div className="feishu-settings__hint">
      <div className="feishu-settings__hint-title">
        <KeyRound size={15} color="var(--primary)" /> {tx('s.FeishuSettingsPanel.10')}{isCallback ? tx('s.FeishuSettingsPanel.11') : tx('s.FeishuSettingsPanel.12')}
      </div>
      <div className="feishu-settings__hint-copy">
        {isCallback ? <>{tx('s.FeishuSettingsPanel.13')}<code>{callbackPath || '/api/integrations/feishu/events'}</code>{tx('s.FeishuSettingsPanel.14')}</> : tx('s.FeishuSettingsPanel.15')}{tx('s.FeishuSettingsPanel.16')}<code>{settingsFile || 'runner-settings.local.json'}</code>
      </div>
    </div>
  );
}

function ReceiveModeField({ onChange, value }) {
  return (
    <label className="form-group feishu-settings__field">
      <span className="ds-mono-label">Receive Mode</span>
      <select className="form-control" value={value || 'websocket'} onChange={(event) => onChange(event.target.value)}>
        <option value="websocket">{tx('s.FeishuSettingsPanel.17')}</option>
        <option value="callback">{tx('s.FeishuSettingsPanel.18')}</option>
      </select>
    </label>
  );
}

function TextField({ label, value, onChange, placeholder }) {
  return (
    <label className="form-group feishu-settings__field">
      <span className="ds-mono-label">{label}</span>
      <input className="form-control" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

function SecretField({ configured, label, onChange, optional = false, value }) {
  return (
    <label className="form-group feishu-settings__field">
      <span className="ds-mono-label">{label} {optional && <small className="feishu-settings__optional">{tx('s.FeishuSettingsPanel.19')}</small>}</span>
      <input className="form-control" type="password" value={value} onChange={(event) => onChange(event.target.value)} placeholder={configured ? tx('s.FeishuSettingsPanel.20') : tx('s.FeishuSettingsPanel.21')} />
    </label>
  );
}

function TextAreaField({ label, onChange, placeholder, value }) {
  return (
    <label className="form-group feishu-settings__field">
      <span className="ds-mono-label">{label}</span>
      <textarea className="form-control" rows={2} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

function Footer({ remote, saving }) {
  const missing = remote?.missing_required || [];
  return (
    <div className="feishu-settings__footer">
      <div className={`feishu-settings__footer-status${missing.length ? ' is-warning' : ''}`}>
        {missing.length ? tx('s.FeishuSettingsPanel.22', { value: missing.join(', ') }) : <><CheckCircle2 size={14} /> {tx('s.FeishuSettingsPanel.23')}</>}
      </div>
      <button className="btn btn-primary" disabled={saving}>{saving ? tx('s.FeishuSettingsPanel.24') : tx('s.FeishuSettingsPanel.25')}</button>
    </div>
  );
}

async function loadFeishuSettings(setRemote, setForm, setError, setLoading) {
  setLoading(true);
  try {
    const data = await connectorsApi.getFeishuSettings();
    setRemote(data);
    setForm(formFromRemote(data));
    setError('');
  } catch (err) {
    setError(err.message || tx('s.FeishuSettingsPanel.26'));
  } finally {
    setLoading(false);
  }
}

async function saveFeishuSettings(event, state) {
  event.preventDefault();
  state.setSaving(true);
  state.setError('');
  try {
    const data = await connectorsApi.updateFeishuSettings(payloadFromForm(state.form));
    state.setRemote(data);
    state.setForm(formFromRemote(data));
    message.success(tx('s.FeishuSettingsPanel.27'));
  } catch (err) {
    state.setError(err.message || tx('s.FeishuSettingsPanel.28'));
  } finally {
    state.setSaving(false);
  }
}

function formFromRemote(data) {
  return {
    ...DEFAULT_FORM,
    allowed_chat_ids: (data?.allowed_chat_ids || []).join(', '),
    allowed_user_ids: (data?.allowed_user_ids || []).join(', '),
    app_id: data?.app_id || '',
    default_chat_id: data?.default_chat_id || '',
    default_user_id: data?.default_user_id || '',
    project_mappings: data?.project_mappings || '',
    receive_mode: data?.receive_mode || 'websocket',
  };
}

function payloadFromForm(form) {
  return {
    ...form,
    allowed_chat_ids: form.allowed_chat_ids,
    allowed_user_ids: form.allowed_user_ids,
    receive_mode: form.receive_mode || 'websocket',
  };
}
