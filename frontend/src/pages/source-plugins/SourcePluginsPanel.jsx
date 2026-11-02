import { AlertTriangle, Plug, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { inboxApi } from '../../api/inbox.js';
import { autonomyRulesApi, sourcePluginsApi } from '../../api/sourcePlugins.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { message } from '../../store/toastStore.js';
import IntegrationSettingsDrawer from '../IntegrationSettingsDrawer';
import { SourcePluginDetail } from './SourcePluginDetail.jsx';
import {
  RESTART_NOTICE, batchTierTargets, healthView, originView, pluginIssue, replacePlugin, settingsDraft,
  settingsPayload, toggleAction, toggleSelection, validateSettingsDraft, versionLabel,
} from './sourcePluginsModel.js';
import './SourcePlugins.css';

const LOGIN_POLL_MS = 2000;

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
      setState(current => ({ ...current, loading: false, error: error.message || '读取来源插件失败' }));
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
      message.success(nextEnabled ? `${plugin.name} 已启用` : `${plugin.name} 已停用`);
    } catch (error) {
      message.error(error.message || '操作失败');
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
          <button aria-label="刷新来源插件" className="source-plugins-refresh" disabled={state.loading} onClick={load} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} /></button>
        </div>
      </header>
      {state.error ? <div className="source-plugins-state is-error" role="alert"><AlertTriangle size={14} /><span>{state.error}</span><button className="btn btn-secondary" onClick={load} type="button">重试</button></div> : null}
      {state.loading && state.plugins.length === 0 ? <PanelLoader label="正在读取来源插件…" /> : null}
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
      <p>还没有可用的来源插件</p>
    </div>
  );
}

/** TD-5 4.1 列表：名称 + 版本 / 来源 / 状态 / 依赖与授权 / 操作。 */
export function SourcePluginList({ plugins, busyId = '', onConfigure, onToggle }) {
  return (
    <ul aria-label="来源插件" className="source-plugins-list">
      {plugins.map(plugin => <SourcePluginRow busy={busyId === plugin.id} key={plugin.id} onConfigure={onConfigure} onToggle={onToggle} plugin={plugin} />)}
    </ul>
  );
}

export function SourcePluginRow({ plugin, busy = false, onConfigure, onToggle }) {
  const health = healthView(plugin);
  const origin = originView(plugin);
  const issue = pluginIssue(plugin);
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
      <span className="source-plugins-issue">{issue || '—'}</span>
      <div className="source-plugins-actions">
        <label className="source-plugin-check">
          <input aria-label={`${plugin.name} 启用`} checked={plugin.enabled} disabled={busy || plugin.plugin_missing} onChange={event => onToggle(plugin, event.target.checked)} type="checkbox" />
          <span>{plugin.enabled ? '已启用' : '启用'}</span>
        </label>
        <button aria-label={`${plugin.name} 设置`} className="btn btn-secondary" onClick={() => onConfigure(plugin.id)} type="button">设置</button>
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

function useOverview(plugin) {
  const [checks, setChecks] = useState(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [login, setLogin] = useState(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const refreshChecks = useCallback(async () => {
    setChecksLoading(true);
    try {
      setChecks(await sourcePluginsApi.checks(plugin.id));
    } catch (error) {
      message.error(error.message || '检测失败');
    } finally {
      setChecksLoading(false);
    }
  }, [plugin.id]);
  useEffect(() => { refreshChecks(); }, [refreshChecks]);
  // 登录进行中时每 2s 取一次进度；结束后重新检测授权。
  useEffect(() => {
    if (login?.state !== 'running') return undefined;
    const timer = setTimeout(async () => {
      try {
        const data = await sourcePluginsApi.loginStatus(plugin.id);
        setLogin(data?.login || null);
        if (data?.login?.state !== 'running') refreshChecks();
      } catch { /* 下次重新检测时再看 */ }
    }, LOGIN_POLL_MS);
    return () => clearTimeout(timer);
  }, [login, plugin.id, refreshChecks]);
  const startLogin = async () => {
    setLoginBusy(true);
    try {
      const data = await sourcePluginsApi.startLogin(plugin.id);
      setLogin(data?.login || null);
      if (data?.login?.state !== 'running') refreshChecks();
    } catch (error) {
      message.error(error.message || '发起登录失败');
    } finally {
      setLoginBusy(false);
    }
  };
  return { checks, checksLoading, login, loginBusy, onLogin: startLogin, onRefreshChecks: refreshChecks };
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
      message.success('设置已保存');
    } catch (error) {
      message.error(error.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };
  const restart = async () => {
    setRestarting(true);
    try {
      onPluginChange(await sourcePluginsApi.restart(plugin.id));
      setNotice('');
      message.success(`${plugin.name} 已重启`);
    } catch (error) {
      message.error(error.message || '重启失败');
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
      message.error(error.message || '读取会话失败');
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
      message.error(error.message || '修改档位失败');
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
    }, '档位已更新，只对之后的消息生效'),
    onChatTier: (chat, tier) => run(() => inboxApi.updateChat(chat.id, { tier: tier || null }), '档位已更新，只对之后的消息生效'),
    onPersonTier: (person, tier) => run(() => inboxApi.updatePerson(person.id, tier || null), '人的档位已更新，只对之后的消息生效'),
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
      message.error(error.message || '读取放权规则失败');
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
      message.error(error.message || '修改放权规则失败');
    } finally {
      setBusy(false);
    }
  };
  return { busy, loading, onModeChange, rules };
}
