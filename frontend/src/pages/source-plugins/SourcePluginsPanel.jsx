import { AlertTriangle, Plug, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { inboxApi } from '../../api/inbox.js';
import { autonomyRulesApi, sourcePluginsApi } from '../../api/sourcePlugins.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { message } from '../../store/toastStore.js';
import IntegrationSettingsDrawer from '../IntegrationSettingsDrawer';
import { SourcePluginDetail } from './SourcePluginDetail.jsx';
import {
  RESTART_NOTICE, batchTierTargets, cliUpdateNotice, healthView, originView, pluginIssue, replacePlugin, settingsDraft,
  settingsPayload, toggleAction, toggleSelection, validateSettingsDraft, versionLabel,
} from './sourcePluginsModel.js';
import { useOverview } from './useSourcePluginOverview.js';
import './SourcePlugins.css';
import { tx } from '../../i18n/tx.js';


// TD-5 第 4 节：设置 · 来源插件。终端视窗（spec 5.0）包住插件列表，"设置"打开详情抽屉（四个 Tab）。
export default function SourcePluginsPanel() {
  const [state, setState] = useState({ loading: true, error: '', plugins: [] });
  const [busyId, setBusyId] = useState('');
  const [openId, setOpenId] = useState('');
  const load = useCallback(async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    try {
      const data = await sourcePluginsApi.list();
      setState({ loading: false, error: '', plugins: data?.plugins || [] });
    } catch (error) {
      setState(current => ({ ...current, loading: false, error: error.message || tx('s.source-plugins.SourcePluginsPanel.1') }));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const updatePlugin = useCallback(next => setState(current => ({ ...current, plugins: replacePlugin(current.plugins, next) })), []);

  const toggle = async (plugin, nextEnabled) => {
    setBusyId(plugin.id);
    try {
      let next = plugin;
      for (const step of toggleAction(plugin, nextEnabled)) next = await sourcePluginsApi[step](plugin.id);
      updatePlugin(next);
      message.success(nextEnabled ? tx('s.source-plugins.SourcePluginsPanel.2', { name: plugin.name }) : tx('s.source-plugins.SourcePluginsPanel.3', { name: plugin.name }));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.4'));
      load();
    } finally {
      setBusyId('');
    }
  };

  const openPlugin = state.plugins.find(plugin => plugin.id === openId) || null;
  return (
    <section className="source-plugins e2b-terminal-window" aria-busy={state.loading}>
      <header className="e2b-window-header">
        <span aria-hidden="true" className="e2b-window-dots"><span className="e2b-dot" /><span className="e2b-dot" /><span className="e2b-dot" /></span>
        <div className="e2b-window-title"><span className="e2b-window-tag">SOURCE PLUGINS</span></div>
        <div className="e2b-window-meta">
          <span className="e2b-meta-code font-mono">{state.plugins.filter(plugin => plugin.enabled).length} ENABLED · {state.plugins.length} TOTAL</span>
          <button aria-label={tx('s.source-plugins.SourcePluginsPanel.5')} className="source-plugins-refresh" disabled={state.loading} onClick={load} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} /></button>
        </div>
      </header>
      {state.error ? <div className="source-plugins-state is-error" role="alert"><AlertTriangle size={14} /><span>{state.error}</span><button className="btn btn-secondary" onClick={load} type="button">{tx('s.source-plugins.SourcePluginsPanel.6')}</button></div> : null}
      {state.loading && state.plugins.length === 0 ? <PanelLoader label={tx('s.source-plugins.SourcePluginsPanel.7')} /> : null}
      {!state.loading && !state.error && state.plugins.length === 0 ? <SourcePluginsEmpty /> : null}
      {state.plugins.length > 0 ? <SourcePluginList busyId={busyId} onConfigure={setOpenId} onToggle={toggle} plugins={state.plugins} /> : null}
      <IntegrationSettingsDrawer onClose={() => setOpenId('')} open={Boolean(openPlugin)} title={openPlugin?.name || ''}>
        {openPlugin ? <SourcePluginDetailContainer key={openPlugin.id} onPluginChange={updatePlugin} plugin={openPlugin} /> : null}
      </IntegrationSettingsDrawer>
    </section>
  );
}

export function SourcePluginsEmpty() {
  return (
    <div className="source-plugins-empty">
      <Plug aria-hidden="true" size={34} />
      <p>{tx('s.source-plugins.SourcePluginsPanel.8')}</p>
    </div>
  );
}

/** TD-5 4.1 列表：名称 + 版本 / 来源 / 状态 / 依赖与授权 / 操作。 */
export function SourcePluginList({ plugins, busyId = '', onConfigure, onToggle }) {
  return (
    <ul aria-label={tx('s.source-plugins.SourcePluginsPanel.9')} className="source-plugins-list">
      {plugins.map(plugin => <SourcePluginRow busy={busyId === plugin.id} key={plugin.id} onConfigure={onConfigure} onToggle={onToggle} plugin={plugin} />)}
    </ul>
  );
}

export function SourcePluginRow({ plugin, busy = false, onConfigure, onToggle }) {
  const health = healthView(plugin);
  const origin = originView(plugin);
  const issue = pluginIssue(plugin);
  const update = issue ? '' : cliUpdateNotice(plugin);
  return (
    <li className="source-plugins-row">
      <div className="source-plugins-name">
        <strong>{plugin.name}</strong>
        <span className="ds-mono-label">{plugin.id} · {versionLabel(plugin)}</span>
      </div>
      <span className="source-plugin-pill" data-tone={origin.tone} title={origin.title}>{origin.label}</span>
      <span className="source-plugins-health">
        <span className="status-dot source-plugin-dot" data-tone={health.tone} />
        <span className="ds-mono-label">{health.label}</span>
      </span>
      <span className="source-plugins-issue" data-tone={update ? 'warning' : undefined}>{issue || update || '—'}</span>
      <div className="source-plugins-actions">
        <label className="source-plugin-check">
          <input aria-label={tx('s.source-plugins.SourcePluginsPanel.10', { name: plugin.name })} checked={plugin.enabled} disabled={busy || plugin.plugin_missing} onChange={event => onToggle(plugin, event.target.checked)} type="checkbox" />
          <span>{plugin.enabled ? tx('s.source-plugins.SourcePluginsPanel.11') : tx('s.source-plugins.SourcePluginsPanel.12')}</span>
        </label>
        <button aria-label={tx('s.source-plugins.SourcePluginsPanel.13', { name: plugin.name })} className="btn btn-secondary" onClick={() => onConfigure(plugin.id)} type="button">{tx('s.source-plugins.SourcePluginsPanel.14')}</button>
      </div>
    </li>
  );
}

function SourcePluginDetailContainer({ plugin, onPluginChange }) {
  const [tab, setTab] = useState('overview');
  const overview = useOverview(plugin);
  const settings = useSettingsForm(plugin, onPluginChange);
  const chats = useChats(plugin, tab === 'chats');
  const rules = useRules(plugin, tab === 'rules');
  return <SourcePluginDetail chats={chats} onTabChange={setTab} overview={overview} plugin={plugin} rules={rules} settings={settings} tab={tab} />;
}

function useSettingsForm(plugin, onPluginChange) {
  const [draft, setDraft] = useState(() => settingsDraft(plugin));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [notice, setNotice] = useState('');
  const save = async () => {
    const nextErrors = validateSettingsDraft(plugin, draft);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSaving(true);
    try {
      const result = await sourcePluginsApi.saveSettings(plugin.id, settingsPayload(plugin, draft));
      onPluginChange(result.plugin);
      // 保存后清空 secret 输入：已保存的值不回显，只显示"已配置"。
      setDraft(current => ({ ...current, secrets: Object.fromEntries(Object.keys(current.secrets).map(key => [key, ''])) }));
      setNotice(result.restart_required ? RESTART_NOTICE : '');
      message.success(tx('s.source-plugins.SourcePluginsPanel.15'));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.16'));
    } finally {
      setSaving(false);
    }
  };
  const restart = async () => {
    setRestarting(true);
    try {
      onPluginChange(await sourcePluginsApi.restart(plugin.id));
      setNotice('');
      message.success(tx('s.source-plugins.SourcePluginsPanel.17', { name: plugin.name }));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.18'));
    } finally {
      setRestarting(false);
    }
  };
  return {
    draft, errors, notice, restarting, saving,
    onChange: (key, value) => setDraft(current => ({ ...current, values: { ...current.values, [key]: value } })),
    onSecretChange: (key, value) => setDraft(current => ({ ...current, secrets: { ...current.secrets, [key]: value } })),
    onRestart: notice === RESTART_NOTICE ? restart : null,
    onSave: save,
  };
}

function useChats(plugin, active) {
  const [chats, setChats] = useState([]);
  const [people, setPeople] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [batchTier, setBatchTier] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [chatList, peopleList] = await Promise.all([inboxApi.listChats({ source: plugin.id }), inboxApi.listPeople(plugin.id)]);
      setChats(chatList || []);
      setPeople(peopleList || []);
      setLoaded(true);
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.19'));
    } finally {
      setLoading(false);
    }
  }, [plugin.id]);
  useEffect(() => { if (active && !loaded) load(); }, [active, loaded, load]);
  const run = async (work, done) => {
    setBusy(true);
    try {
      await work();
      if (done) message.success(done);
      await load();
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.20'));
    } finally {
      setBusy(false);
    }
  };
  return {
    batchTier, busy, chats, loading, people, selected,
    onSelect: (id, checked) => setSelected(current => toggleSelection(current, id, checked)),
    onSelectAll: checked => setSelected(checked ? new Set(chats.map(chat => chat.id)) : new Set()),
    onBatchTierChange: setBatchTier,
    onApplyBatch: () => run(async () => {
      for (const id of batchTierTargets(chats, selected, batchTier)) await inboxApi.updateChat(id, { tier: batchTier || null });
      setSelected(new Set());
    }, tx('s.source-plugins.SourcePluginsPanel.21')),
    onChatTier: (chat, tier) => run(() => inboxApi.updateChat(chat.id, { tier: tier || null }), tx('s.source-plugins.SourcePluginsPanel.21')),
    onPersonTier: (person, tier) => run(() => inboxApi.updatePerson(person.id, tier || null), tx('s.source-plugins.SourcePluginsPanel.22')),
  };
}

function useRules(plugin, active) {
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRules(await autonomyRulesApi.list({ source: plugin.id }) || []);
      setLoaded(true);
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.23'));
    } finally {
      setLoading(false);
    }
  }, [plugin.id]);
  useEffect(() => { if (active && !loaded) load(); }, [active, loaded, load]);
  const onModeChange = async (rule, mode) => {
    setBusy(true);
    try {
      const result = await autonomyRulesApi.setMode(rule.id, mode);
      setRules(current => current.map(item => item.id === rule.id ? { ...item, ...result.rule } : item));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.SourcePluginsPanel.24'));
    } finally {
      setBusy(false);
    }
  };
  return { busy, loading, onModeChange, rules };
}
