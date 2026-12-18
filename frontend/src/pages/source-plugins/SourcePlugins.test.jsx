import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatsTab, OverviewTab, RulesTab, SettingsTab, SourcePluginDetail } from './SourcePluginDetail.jsx';
import { SourcePluginList, SourcePluginsEmpty } from './SourcePluginsPanel.jsx';
import { RESTART_NOTICE, settingsDraft } from './sourcePluginsModel.js';

// TD-5 第 4 节：来源插件设置组件。全部为构造数据。
const noop = () => {};
const LEAK = 'leaked-secret-value-123';
const PLUGIN = {
  id: 'demo', name: '演示来源', description: '演示用插件', version: '1.2.0', installed_version: '1.2.0', origin: 'local',
  installed: true, enabled: true, running: true, mode: 'stream', plugin_missing: false,
  requires: [{ bin: 'demo-cli', install_doc: 'https://example.test/install' }],
  auth: { check: true, login: true },
  settings: [
    { key: 'DEMO_SELF', label: '你的 ID', type: 'text', role: 'self_id', required: true, default: null, options: [] },
    { key: 'DEMO_KINDS', label: '监听范围', type: 'multi', options: ['direct', 'group'], default: ['direct'] },
    { key: 'DEMO_TOKEN', label: '访问令牌', type: 'secret', required: false, options: [] },
  ],
  // 即使接口误带了 secret 的值，页面也不能回显。
  values: { DEMO_SELF: 'me-1', DEMO_KINDS: ['direct'], DEMO_TOKEN: LEAK },
  secrets: { DEMO_TOKEN: { configured: true } },
  health: { state: 'failed', reason: 'auth_required', last_error: 'auth failed', stderr_tail: 'error: token expired' },
  gaps: [{ start: '2026-10-01T00:00:00Z', end: '' }],
};
const CHECKS = { requires_missing: ['demo-cli'], auth: { status: 'unauthorized', detail: 'not logged in' } };
const settingsProps = { draft: settingsDraft(PLUGIN), onChange: noop, onRestart: null, onSave: noop, onSecretChange: noop };
const CHATS = [
  { id: 1, source: 'demo', chat_type: 'direct', label: '甲', tier: { effective: 'triage', from: 'system', override: '' } },
  { id: 2, source: 'demo', chat_type: 'group', label: '项目群', tier: { effective: 'context_only', from: 'chat', override: 'context_only' } },
];
const PEOPLE = [{ id: 9, person_key: 'u-9', display_name: '乙', tier_override: 'excluded' }];
const RULES = [{ id: 5, action_type: 'reply.send', source: 'demo', scope_kind: 'chat', scope_key: 'c-1', label: '代回复', mode: 'ask', streak: 2, auto_runs: 0, releasable: true, last_auto_at: '' }];
const chatsProps = { chats: CHATS, people: PEOPLE, selected: new Set([1]), onSelect: noop, onSelectAll: noop, onBatchTierChange: noop, onApplyBatch: noop, onChatTier: noop, onPersonTier: noop };

test('list row: name + mono version, LOCAL warning pill, health dot, reason, toggle and settings', () => {
  const html = renderToStaticMarkup(<SourcePluginList onConfigure={noop} onToggle={noop} plugins={[PLUGIN, { ...PLUGIN, id: 'cat', name: '官方', origin: 'catalog', enabled: false, installed: false, health: { state: 'disabled' } }]} />);
  for (const text of ['演示来源', 'demo · v1.2.0', 'LOCAL', '本地插件，未经审查', 'FAILED', '未登录或登录已失效', '演示来源 启用', '演示来源 设置', 'CATALOG', 'DISABLED', '未安装']) {
    expect(html).toContain(text);
  }
  expect(html).toContain('data-tone="warning"');
  expect(html).not.toContain('btn-primary');
  expect(renderToStaticMarkup(<SourcePluginsEmpty />)).toContain('还没有可用的来源插件');
});

test('detail renders all four tabs with the active one selected', () => {
  for (const [tab, marker] of [['overview', 'REQUIRES'], ['settings', '访问令牌'], ['chats', 'CHATS · 2'], ['rules', '代回复']]) {
    const html = renderToStaticMarkup(
      <SourcePluginDetail
        chats={chatsProps} onTabChange={noop} overview={{ checks: CHECKS }} plugin={PLUGIN}
        rules={{ rules: RULES, onModeChange: noop }} settings={settingsProps} tab={tab}
      />,
    );
    for (const label of ['概览', '设置', '会话', '授权']) expect(html).toContain(label);
    expect(html).toMatch(new RegExp(`aria-selected="true"[^>]*id="source-plugin-tabbtn-${tab}"`));
    expect(html).toContain(marker);
  }
});

test('overview: dependencies, auth with login entry, health, stderr tail and gap notice', () => {
  const html = renderToStaticMarkup(<OverviewTab checks={CHECKS} login={{ state: 'running', output: 'open https://login.example.test code ABCD-1234' }} onLogin={noop} onRefreshChecks={noop} plugin={PLUGIN} />);
  for (const text of ['演示用插件', 'VERSION', 'v1.2.0', 'LOCAL', 'STREAM', 'demo-cli', 'MISSING', '安装说明', '未登录', 'not logged in', '重新检测', '登录',
    'LOGIN · RUNNING', 'ABCD-1234', 'auth failed', 'STDERR · TAIL', 'error: token expired', 'GAPS', '可能漏收']) {
    expect(html).toContain(text);
  }
  const authorized = renderToStaticMarkup(<OverviewTab checks={{ requires_missing: [], auth: { status: 'authorized', detail: '' } }} plugin={{ ...PLUGIN, health: { state: 'healthy' }, gaps: [] }} />);
  expect(authorized).toContain('已登录');
  expect(authorized).toContain('FOUND');
  expect(authorized).not.toContain('>登录<');
});

test('settings: secret fields are write-only and never echo stored values', () => {
  const html = renderToStaticMarkup(<SettingsTab plugin={PLUGIN} {...settingsProps} />);
  expect(html).not.toContain(LEAK);
  expect(html).not.toContain('secret://');
  expect(html).toMatch(/<input autoComplete="new-password" class="form-control" id="source-plugin-setting-DEMO_TOKEN" placeholder="已配置，留空不覆盖" spellCheck="false" type="password" value=""\/>/);
  const unconfigured = renderToStaticMarkup(<SettingsTab plugin={{ ...PLUGIN, secrets: { DEMO_TOKEN: { configured: false } } }} {...settingsProps} />);
  expect(unconfigured).toContain('placeholder="未配置"');
  // self_id 单独标出；非秘密值照常显示。
  expect(html).toContain('本人 ID（用于识别你自己发的消息）');
  expect(html).toContain('is-self-id');
  expect(html).toContain('value="me-1"');
  // 只有一个主色按钮（模态层单点强调）。
  expect(html.match(/btn-primary/g)).toHaveLength(1);
});

test('settings: restart hint with secondary restart after saving a running plugin', () => {
  const html = renderToStaticMarkup(<SettingsTab plugin={PLUGIN} {...settingsProps} notice={RESTART_NOTICE} onRestart={noop} />);
  expect(html).toContain('重启后生效');
  expect(html).toMatch(/class="btn btn-secondary"[^>]*>.*重启<\/button>/);
  expect(renderToStaticMarkup(<SettingsTab plugin={{ ...PLUGIN, installed: false }} {...settingsProps} />)).toContain('插件还没安装');
});

test('chats tab: per-chat tiers, batch change and people tiers', () => {
  const html = renderToStaticMarkup(<ChatsTab {...chatsProps} />);
  for (const text of ['CHATS · 2', '全选', '已选 1', '批量改档位', '甲', '项目群', '帮你盯着', '只当背景', 'PEOPLE · 1', '乙', 'u-9', '乙 档位']) {
    expect(html).toContain(text);
  }
  expect(renderToStaticMarkup(<ChatsTab {...chatsProps} chats={[]} people={[]} />)).toContain('这个来源还没有送来会话');
});

test('rules tab: source-filtered rules with mode select', () => {
  const html = renderToStaticMarkup(<RulesTab onModeChange={noop} rules={RULES} />);
  for (const text of ['代回复', 'reply.send · 会话 · c-1', '连续批准 2', '问我', '自动', '禁止', '代回复 模式']) expect(html).toContain(text);
  expect(renderToStaticMarkup(<RulesTab rules={[]} />)).toContain('这个来源还没有放权规则');
});

test('self id picker suggests candidates and fills the field on "就是我"', async () => {
  const { SelfIdPickerView } = await import('./SelfIdPicker.jsx');
  const { selfIdValue } = await import('./sourcePluginsModel.js');
  const setting = { key: 'DWS_SELF_ID', type: 'text', role: 'self_id' };
  const state = { loading: false, error: '', candidates: [{ sender_key: 'od-me', name: '我', direct_chats: 5, chats: 7, messages: 30, likely: true }] };
  const html = renderToStaticMarkup(<SelfIdPickerView onChange={() => {}} onRefresh={() => {}} setting={setting} state={state} value="" />);
  for (const text of ['我', '推荐', '出现在 5 个单聊', '就是我']) expect(html).toContain(text);
  expect(renderToStaticMarkup(<SelfIdPickerView onChange={() => {}} onRefresh={() => {}} setting={setting} state={{ ...state, candidates: [] }} value="" />)).toContain('还认不出来');
  expect(selfIdValue(setting, '', 'od-me')).toBe('od-me');
  expect(selfIdValue({ ...setting, type: 'list' }, ['od-old'], 'od-me')).toEqual(['od-old', 'od-me']);
  expect(html).not.toContain('btn-primary');
});

const UPDATE = { bin: 'demo-cli', package: 'demo-cli', current: '1.0.69', latest: '1.0.70', available: true, method: 'npm', checked_at: '', error: '' };
const UPDATABLE = { ...PLUGIN, health: { state: 'healthy' }, requires: [{ bin: 'demo-cli', install_doc: 'https://example.test/install', update: UPDATE }] };
const FOUND = { requires_missing: [], auth: { status: 'authorized', detail: '' } };

test('overview: a newer CLI version shows current, UPDATE pill and an upgrade button', () => {
  const html = renderToStaticMarkup(<OverviewTab checks={{ ...FOUND, updates: [UPDATE] }} onLogin={noop} onRefreshChecks={noop} onUpgrade={noop} plugin={UPDATABLE} />);
  for (const text of ['v1.0.69', 'UPDATE · v1.0.70', '升级']) expect(html).toContain(text);
  expect(html).not.toContain('手动升级说明');
});

test('overview: manual installs link to the install doc; up to date says so; upgrade output is shown', () => {
  const manual = renderToStaticMarkup(<OverviewTab checks={{ ...FOUND, updates: [{ ...UPDATE, method: 'manual' }] }} onRefreshChecks={noop} plugin={UPDATABLE} />);
  expect(manual).toContain('手动升级说明');
  expect(manual).not.toContain('>升级<');
  const latest = renderToStaticMarkup(<OverviewTab checks={{ ...FOUND, updates: [{ ...UPDATE, current: '1.0.70', available: false }] }} onRefreshChecks={noop} plugin={UPDATABLE} />);
  expect(latest).toContain('已是最新');
  expect(latest).not.toContain('UPDATE ·');
  const running = renderToStaticMarkup(<OverviewTab checks={{ ...FOUND, updates: [UPDATE] }} onRefreshChecks={noop} plugin={UPDATABLE}
    upgrades={{ 'demo-cli': { bin: 'demo-cli', state: 'running', method: 'npm', output: '$ npm install -g demo-cli@latest', from: '1.0.69', to: '' } }} />);
  for (const text of ['UPGRADE · RUNNING · NPM', '$ npm install -g demo-cli@latest', '升级中…']) expect(running).toContain(text);
});

test('list row: shows the new CLI version when there is no other issue', () => {
  const html = renderToStaticMarkup(<SourcePluginList onConfigure={noop} onToggle={noop} plugins={[UPDATABLE]} />);
  expect(html).toContain('demo-cli 有新版本 1.0.70');
  const failing = renderToStaticMarkup(<SourcePluginList onConfigure={noop} onToggle={noop} plugins={[{ ...UPDATABLE, health: PLUGIN.health }]} />);
  expect(failing).not.toContain('有新版本');
});

test('a missing CLI offers one-click install when the plugin declares how, or says Node.js is needed', () => {
  const plugin = install => ({ ...PLUGIN, requires: [{ bin: 'demo-cli', install_doc: 'https://example.test/doc', install }] });
  const missing = { requires_missing: ['demo-cli'], auth: { status: 'unauthorized', detail: '' } };
  const render = (install, props = {}) => renderToStaticMarkup(<OverviewTab checks={missing} onInstall={() => {}} onRefreshChecks={() => {}} plugin={plugin(install)} {...props} />);
  expect(render('ready')).toContain('安装</button>');
  expect(render('needs_npm')).toContain('要先装 Node.js');
  expect(render('needs_npm')).not.toContain('安装</button>');
  expect(render('')).not.toContain('安装</button>');
  const running = render('ready', { installing: true, install: { bin: 'demo-cli', state: 'running', output: 'downloading' } });
  expect(running).toContain('INSTALL · RUNNING');
  expect(running).toContain('downloading');
});
