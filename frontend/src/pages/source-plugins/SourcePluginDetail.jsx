import { KeyRound, RefreshCw, RotateCcw } from 'lucide-react';
import { TIER_LABELS, TIER_OPTIONS, chatTitle, chatTypeLabel } from '../messages/messagesModel.js';
import {
  PLUGIN_TABS, RULE_MODE_OPTIONS, allSelected, authStatusText, gapNotices, healthView, isSecret, listToText,
  needsLogin, originView, personTitle, pluginIssue, ruleScopeText, ruleTitle, secretPlaceholder, settingLabel,
  textToList, toggleMultiValue, versionLabel,
} from './sourcePluginsModel.js';
import SelfIdPicker from './SelfIdPicker.jsx';

// TD-5 4.2：插件详情（放在 IntegrationSettingsDrawer 里）。四个 Tab：概览 / 设置 / 会话 / 授权。
// 纯渲染组件：状态与请求在 SourcePluginsPanel。同一模态层只有"保存"一个主色按钮（spec 0.3）。
export function SourcePluginDetail({ plugin, tab, onTabChange, overview, settings, chats, rules }) {
  if (!plugin) return null;
  return (
    <div className="source-plugin-detail">
      <div aria-label="插件详情" className="source-plugin-tabs" role="tablist">
        {PLUGIN_TABS.map(([id, label, code]) => (
          <button
            aria-controls={`source-plugin-tab-${id}`}
            aria-selected={tab === id}
            id={`source-plugin-tabbtn-${id}`}
            key={id}
            onClick={() => onTabChange(id)}
            role="tab"
            type="button"
          >
            {label}<span>{code}</span>
          </button>
        ))}
      </div>
      {PLUGIN_TABS.map(([id]) => (
        <div aria-labelledby={`source-plugin-tabbtn-${id}`} className="source-plugin-tabpanel" hidden={tab !== id} id={`source-plugin-tab-${id}`} key={id} role="tabpanel">
          {tab === id && id === 'overview' ? <OverviewTab plugin={plugin} {...overview} /> : null}
          {tab === id && id === 'settings' ? <SettingsTab plugin={plugin} {...settings} /> : null}
          {tab === id && id === 'chats' ? <ChatsTab plugin={plugin} {...chats} /> : null}
          {tab === id && id === 'rules' ? <RulesTab {...rules} /> : null}
        </div>
      ))}
    </div>
  );
}

export function OverviewTab({ plugin, checks = null, checksLoading = false, login = null, loginBusy = false, onLogin, onRefreshChecks }) {
  const health = healthView(plugin);
  const origin = originView(plugin);
  const issue = pluginIssue(plugin, checks);
  const gaps = gapNotices(plugin);
  const showLogin = plugin.auth?.login && (needsLogin(plugin, checks) || login);
  return (
    <div className="source-plugin-overview">
      {plugin.description ? <p className="source-plugin-description">{plugin.description}</p> : null}
      <dl className="source-plugin-facts">
        <Fact label="VERSION" value={versionLabel(plugin) || '—'} />
        <Fact label="ORIGIN" value={origin.label} tone={origin.tone} />
        <Fact label="MODE" value={String(plugin.mode || '—').toUpperCase()} />
        <Fact label="STATUS" value={health.label} tone={health.tone} />
      </dl>
      <section className="source-plugin-block" aria-label="依赖">
        <h4 className="ds-mono-label">REQUIRES</h4>
        {plugin.requires?.length ? (
          <ul className="source-plugin-requires">
            {plugin.requires.map(item => {
              const missing = checks?.requires_missing?.includes(item.bin);
              return (
                <li key={item.bin}>
                  <code>{item.bin}</code>
                  <span className="source-plugin-pill" data-tone={!checks ? 'muted' : missing ? 'error' : 'success'}>{!checks ? 'UNCHECKED' : missing ? 'MISSING' : 'FOUND'}</span>
                  {missing && item.install_doc ? <a href={item.install_doc} rel="noreferrer" target="_blank">安装说明</a> : null}
                </li>
              );
            })}
          </ul>
        ) : <p className="source-plugin-muted">不依赖外部程序</p>}
      </section>
      <section className="source-plugin-block" aria-label="授权">
        <h4 className="ds-mono-label">AUTH</h4>
        <div className="source-plugin-row">
          <span>{authStatusText(plugin, checks)}</span>
          {checks?.auth?.detail ? <code className="source-plugin-inline-code">{checks.auth.detail}</code> : null}
          <button className="btn btn-secondary" disabled={checksLoading} onClick={onRefreshChecks} type="button">
            <RefreshCw className={checksLoading ? 'is-spinning' : ''} size={14} />重新检测
          </button>
          {showLogin ? <button className="btn btn-secondary" disabled={loginBusy} onClick={onLogin} type="button"><KeyRound size={14} />登录</button> : null}
        </div>
        {login ? (
          <div className="source-plugin-login" aria-live="polite">
            <span className="ds-mono-label">LOGIN · {String(login.state).toUpperCase()}</span>
            <pre className="source-plugin-terminal">{login.output || '等待登录程序输出…'}</pre>
            <small>按上面的链接或设备码完成登录；凭据由插件背后的程序自己保管，玄武不读也不存。</small>
          </div>
        ) : null}
      </section>
      <section className="source-plugin-block" aria-label="健康">
        <h4 className="ds-mono-label">HEALTH</h4>
        <div className="source-plugin-row">
          <span className="status-dot source-plugin-dot" data-tone={health.tone} />
          <span>{health.text}</span>
          {issue ? <span className="source-plugin-issue">{issue}</span> : null}
        </div>
        {plugin.health?.last_error ? <p className="source-plugin-error">{plugin.health.last_error}</p> : null}
        {plugin.health?.stderr_tail ? (
          <>
            <span className="ds-mono-label">STDERR · TAIL</span>
            <pre className="source-plugin-terminal">{plugin.health.stderr_tail}</pre>
          </>
        ) : null}
      </section>
      {gaps.length ? (
        <section className="source-plugin-block" aria-label="断档">
          <h4 className="ds-mono-label">GAPS</h4>
          <ul className="source-plugin-gaps">{gaps.map(text => <li key={text}>{text}</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}

function Fact({ label, value, tone = '' }) {
  return (
    <div className="source-plugin-fact">
      <dt>{label}</dt>
      <dd data-tone={tone || undefined}>{value}</dd>
    </div>
  );
}

export function SettingsTab({ plugin, draft, errors = {}, saving = false, notice = '', restarting = false, onChange, onSecretChange, onSave, onRestart }) {
  if (!plugin.installed) return <p className="source-plugin-muted">插件还没安装。打开列表里的启用开关即可安装并启用。</p>;
  const fields = plugin.settings || [];
  return (
    <form className="source-plugin-settings" onSubmit={event => { event.preventDefault(); onSave(); }}>
      {fields.length === 0 ? <p className="source-plugin-muted">这个插件没有可调的设置。</p> : null}
      {fields.map(setting => (
        <SettingField
          error={errors[setting.key]}
          key={setting.key}
          onChange={value => (isSecret(setting) ? onSecretChange : onChange)(setting.key, value)}
          plugin={plugin}
          setting={setting}
          value={isSecret(setting) ? draft.secrets[setting.key] ?? '' : draft.values[setting.key]}
        />
      ))}
      {notice ? (
        <div className="source-plugin-notice" role="status">
          <span>{notice}</span>
          {onRestart ? <button className="btn btn-secondary" disabled={restarting} onClick={onRestart} type="button"><RotateCcw size={14} />重启</button> : null}
        </div>
      ) : null}
      <div className="source-plugin-save">
        <button className="btn btn-primary" disabled={saving || fields.length === 0} type="submit">{saving ? '保存中…' : '保存'}</button>
      </div>
    </form>
  );
}

export function SettingField({ plugin, setting, value, error, onChange }) {
  const id = `source-plugin-setting-${setting.key}`;
  const selfId = setting.role === 'self_id';
  return (
    <div className={`source-plugin-field${selfId ? ' is-self-id' : ''}`}>
      <label className="ds-mono-label" htmlFor={id}>{settingLabel(setting)}{setting.required ? ' *' : ''}</label>
      {renderControl({ id, plugin, setting, value, onChange })}
      {setting.description ? <small>{setting.description}</small> : null}
      {setting.type === 'list' ? <small>一行一项</small> : null}
      {selfId && plugin.installed ? <SelfIdPicker onChange={onChange} plugin={plugin} setting={setting} value={value} /> : null}
      {error ? <small className="source-plugin-field-error">{error}</small> : null}
    </div>
  );
}

function renderControl({ id, plugin, setting, value, onChange }) {
  if (isSecret(setting)) {
    // 只写不回显：value 只来自本次输入，不会被已保存的值填充（沿用 API Key 字段的交互）。
    return <input autoComplete="new-password" className="form-control" id={id} onChange={event => onChange(event.target.value)} placeholder={secretPlaceholder(plugin, setting)} spellCheck={false} type="password" value={value} />;
  }
  if (setting.type === 'bool') {
    return <label className="source-plugin-check"><input checked={value === true} id={id} onChange={event => onChange(event.target.checked)} type="checkbox" /><span>启用</span></label>;
  }
  if (setting.type === 'select') {
    return (
      <select className="form-control" id={id} onChange={event => onChange(event.target.value)} value={value || ''}>
        {!setting.required ? <option value="">未设置</option> : null}
        {setting.options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  }
  if (setting.type === 'multi') {
    return (
      <div className="source-plugin-options" id={id}>
        {setting.options.map(option => (
          <label className="source-plugin-check" key={option}>
            <input checked={(value || []).includes(option)} onChange={event => onChange(toggleMultiValue(value, option, event.target.checked))} type="checkbox" />
            <span>{option}</span>
          </label>
        ))}
      </div>
    );
  }
  if (setting.type === 'list') {
    return <textarea className="form-control" id={id} onChange={event => onChange(textToList(event.target.value))} rows={3} spellCheck={false} defaultValue={listToText(value)} />;
  }
  return <input className="form-control" id={id} onChange={event => onChange(event.target.value)} spellCheck={false} type="text" value={value || ''} />;
}

export function ChatsTab({
  chats = [], people = [], selected = new Set(), loading = false, batchTier = '', busy = false,
  onSelect, onSelectAll, onBatchTierChange, onApplyBatch, onChatTier, onPersonTier,
}) {
  if (loading && chats.length === 0) return <p className="source-plugin-muted"><RefreshCw className="is-spinning" size={14} />加载会话…</p>;
  return (
    <div className="source-plugin-chats">
      <section className="source-plugin-block" aria-label="会话档位">
        <h4 className="ds-mono-label">CHATS · {chats.length}</h4>
        {chats.length === 0 ? <p className="source-plugin-muted">这个来源还没有送来会话。</p> : (
          <>
            <div className="source-plugin-batch">
              <label className="source-plugin-check">
                <input checked={allSelected(chats, selected)} onChange={event => onSelectAll(event.target.checked)} type="checkbox" />
                <span>全选</span>
              </label>
              <span className="source-plugin-muted">已选 {selected.size}</span>
              <select aria-label="批量档位" className="form-control" onChange={event => onBatchTierChange(event.target.value)} value={batchTier}>
                {TIER_OPTIONS.map(([value, label]) => <option key={value || 'default'} value={value}>{label}</option>)}
              </select>
              <button className="btn btn-secondary" disabled={busy || selected.size === 0} onClick={onApplyBatch} type="button">批量改档位</button>
            </div>
            <ul className="source-plugin-list-rows">
              {chats.map(chat => (
                <li key={chat.id}>
                  <label className="source-plugin-check">
                    <input checked={selected.has(chat.id)} onChange={event => onSelect(chat.id, event.target.checked)} type="checkbox" />
                    <span className="source-plugin-row-title">{chatTitle(chat)}</span>
                  </label>
                  <span className="ds-mono-label">{chatTypeLabel(chat)} · {TIER_LABELS[chat.tier?.effective] || '—'}</span>
                  <select aria-label={`${chatTitle(chat)} 档位`} className="form-control" disabled={busy} onChange={event => onChatTier(chat, event.target.value)} value={chat.tier?.override || ''}>
                    {TIER_OPTIONS.map(([value, label]) => <option key={value || 'default'} value={value}>{label}</option>)}
                  </select>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section className="source-plugin-block" aria-label="人的档位">
        <h4 className="ds-mono-label">PEOPLE · {people.length}</h4>
        <small className="source-plugin-muted">人的档位作用于和这个人的单聊；会话上的设置优先。</small>
        {people.length === 0 ? <p className="source-plugin-muted">还没有记录到对方。</p> : (
          <ul className="source-plugin-list-rows">
            {people.map(person => (
              <li key={person.id}>
                <span className="source-plugin-row-title">{personTitle(person)}</span>
                <span className="ds-mono-label">{person.person_key}</span>
                <select aria-label={`${personTitle(person)} 档位`} className="form-control" disabled={busy} onChange={event => onPersonTier(person, event.target.value)} value={person.tier_override || ''}>
                  {TIER_OPTIONS.map(([value, label]) => <option key={value || 'default'} value={value}>{label}</option>)}
                </select>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function RulesTab({ rules = [], loading = false, busy = false, onModeChange }) {
  if (loading && rules.length === 0) return <p className="source-plugin-muted"><RefreshCw className="is-spinning" size={14} />加载放权规则…</p>;
  if (rules.length === 0) return <p className="source-plugin-muted">这个来源还没有放权规则。批准过一次这个来源的动作后，规则会出现在这里。</p>;
  return (
    <ul className="source-plugin-list-rows source-plugin-rules">
      {rules.map(rule => (
        <li key={rule.id}>
          <div className="source-plugin-rule-text">
            <span className="source-plugin-row-title">{ruleTitle(rule)}</span>
            <span className="ds-mono-label">{rule.action_type} · {ruleScopeText(rule)}</span>
            <small className="source-plugin-muted">连续批准 {rule.streak} · 自动 {rule.auto_runs} 次{rule.last_auto_at ? ` · 最近 ${rule.last_auto_at}` : ''}</small>
          </div>
          <select aria-label={`${ruleTitle(rule)} 模式`} className="form-control" disabled={busy} onChange={event => onModeChange(rule, event.target.value)} value={rule.mode}>
            {RULE_MODE_OPTIONS.map(([value, label]) => <option disabled={value === 'auto' && !rule.releasable} key={value} value={value}>{label}</option>)}
          </select>
        </li>
      ))}
    </ul>
  );
}
