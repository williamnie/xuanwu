import { expect, test } from 'bun:test';
import {
  PLUGIN_TABS, batchTierTargets, gapNotices, healthView, needsLogin, originView, pluginIssue, replacePlugin,
  settingLabel, settingsDraft, settingsPayload, textToList, toggleAction, toggleMultiValue, validateSettingsDraft, versionLabel,
} from './sourcePluginsModel.js';

// TD-5 第 4 节：来源插件设置的页面模型。全部为构造数据。
const PLUGIN = {
  id: 'demo', name: '演示', version: '1.2.0', installed_version: '1.2.0', origin: 'catalog', installed: true, enabled: true,
  auth: { check: true, login: true },
  settings: [
    { key: 'SELF', label: '你的 ID', type: 'text', role: 'self_id', required: true, default: null },
    { key: 'KINDS', label: '范围', type: 'multi', options: ['a', 'b'], default: ['a'] },
    { key: 'GROUPS', label: '群', type: 'list', default: [] },
    { key: 'ON', label: '开关', type: 'bool', default: false },
    { key: 'TOKEN', label: '令牌', type: 'secret', required: true },
  ],
  values: { SELF: 'me', KINDS: ['a', 'b'] },
  secrets: { TOKEN: { configured: true } },
  health: { state: 'healthy', reason: '' },
  gaps: [],
};

test('four tabs in TD-5 4.2 order', () => {
  expect(PLUGIN_TABS.map(([id]) => id)).toEqual(['overview', 'settings', 'chats', 'rules']);
  expect(PLUGIN_TABS.map(([, label]) => label)).toEqual(['概览', '设置', '会话', '授权']);
});

test('health five states map to spec 5.5 tones; origin LOCAL is a warning pill', () => {
  expect(['healthy', 'degraded', 'disconnected', 'failed', 'disabled'].map(state => healthView({ health: { state } }).tone))
    .toEqual(['success', 'warning', 'warning', 'error', 'muted']);
  expect(healthView({}).label).toBe('DISABLED');
  expect(originView({ origin: 'local' })).toMatchObject({ label: 'LOCAL', tone: 'warning', title: '本地插件，未经审查' });
  expect(originView({ origin: 'catalog' }).label).toBe('CATALOG');
  expect(versionLabel({ version: '2.0.0', installed_version: '1.0.0' })).toBe('v2.0.0 · 已装 v1.0.0');
});

test('issue column explains missing dependencies and login', () => {
  expect(pluginIssue(PLUGIN)).toBe('');
  expect(pluginIssue({ ...PLUGIN, installed: false, health: { state: 'disabled' } })).toBe('未安装');
  expect(pluginIssue(PLUGIN, { requires_missing: ['dws'], auth: { status: 'authorized' } })).toBe('缺少依赖：dws');
  expect(pluginIssue(PLUGIN, { requires_missing: [], auth: { status: 'unauthorized' } })).toBe('未登录');
  expect(pluginIssue({ ...PLUGIN, health: { state: 'failed', reason: 'auth_required' } })).toBe('未登录或登录已失效');
  expect(needsLogin({ ...PLUGIN, health: { state: 'failed', reason: 'auth_required' } })).toBe(true);
  expect(needsLogin(PLUGIN, { auth: { status: 'authorized' } })).toBe(false);
  expect(needsLogin({ ...PLUGIN, auth: { check: true, login: false } }, { auth: { status: 'unauthorized' } })).toBe(false);
});

test('toggle installs first when needed', () => {
  expect(toggleAction({ installed: false }, true)).toEqual(['install', 'enable']);
  expect(toggleAction({ installed: true }, true)).toEqual(['enable']);
  expect(toggleAction({ installed: true }, false)).toEqual(['disable']);
});

test('draft keeps saved values, falls back to defaults and never pre-fills secrets', () => {
  const draft = settingsDraft(PLUGIN);
  expect(draft).toEqual({ values: { SELF: 'me', KINDS: ['a', 'b'], GROUPS: [], ON: false }, secrets: { TOKEN: '' } });
  expect(settingLabel(PLUGIN.settings[0])).toContain('本人 ID（用于识别你自己发的消息）');
});

test('payload sends non-secret values; secrets only when typed (blank keeps current)', () => {
  const draft = settingsDraft(PLUGIN);
  expect(settingsPayload(PLUGIN, draft)).toEqual({ values: { SELF: 'me', KINDS: ['a', 'b'], GROUPS: [], ON: false } });
  const typed = { ...draft, values: { ...draft.values, SELF: '  me-2 ' }, secrets: { TOKEN: 'new-token' } };
  expect(settingsPayload(PLUGIN, typed)).toEqual({ values: { SELF: 'me-2', KINDS: ['a', 'b'], GROUPS: [], ON: false }, secrets: { TOKEN: 'new-token' } });
});

test('required validation: configured secret may stay blank; empty text fails', () => {
  expect(validateSettingsDraft(PLUGIN, settingsDraft(PLUGIN))).toEqual({});
  const unconfigured = { ...PLUGIN, secrets: { TOKEN: { configured: false } }, values: {} };
  expect(validateSettingsDraft(unconfigured, settingsDraft(unconfigured))).toEqual({ SELF: '必填', TOKEN: '必填' });
});

test('list / multi helpers', () => {
  expect(textToList('a\n b ,c\n\n')).toEqual(['a', 'b', 'c']);
  expect(toggleMultiValue(['a'], 'b', true)).toEqual(['a', 'b']);
  expect(toggleMultiValue(['a', 'b'], 'a', false)).toEqual(['b']);
});

test('batch tier skips chats already at the target override', () => {
  const chats = [{ id: 1, tier: { override: 'triage' } }, { id: 2, tier: { override: '' } }, { id: 3, tier: { override: '' } }];
  expect(batchTierTargets(chats, new Set([1, 2]), 'triage')).toEqual([2]);
  expect(batchTierTargets(chats, new Set([1, 2]), '')).toEqual([1]);
});

test('gap notices and plugin replacement', () => {
  expect(gapNotices({ gaps: [{ start: 'S', end: '' }, { start: 'A', end: 'B', abandoned: true }, {}] }, value => value))
    .toEqual(['S – 至今 可能漏收', 'A – B 可能漏收（补拉已放弃）']);
  expect(replacePlugin([{ id: 'a', v: 1 }], { id: 'a', v: 2 })).toEqual([{ id: 'a', v: 2 }]);
  expect(replacePlugin([{ id: 'a' }], { id: 'b' })).toEqual([{ id: 'a' }, { id: 'b' }]);
});

test('self id missing is spelled out in the plugin list', () => {
  const plugin = { installed: true, health: { state: 'degraded', reason: 'self_id_missing' } };
  expect(pluginIssue(plugin)).toContain('你是谁');
});

test('cli updates: fresh checks win over the cached list value; notice and upgrade labels', async () => {
  const { cliUpdateFor, cliUpdateNotice, cliUpgradeLabel } = await import('./sourcePluginsModel.js');
  const cached = { bin: 'dws', latest: '1.0.70', available: true };
  const plugin = { requires: [{ bin: 'dws', update: cached }, { bin: 'other', update: null }] };
  expect(cliUpdateFor(plugin, null, 'dws')).toBe(cached);
  expect(cliUpdateFor(plugin, { updates: [{ bin: 'dws', latest: '1.0.71' }] }, 'dws').latest).toBe('1.0.71');
  expect(cliUpdateFor(plugin, null, 'other')).toBeNull();
  expect(cliUpdateNotice(plugin)).toBe('dws 有新版本 1.0.70');
  expect(cliUpdateNotice({ requires: [{ bin: 'dws', update: { ...cached, available: false } }] })).toBe('');
  expect(cliUpgradeLabel({ state: 'succeeded', to: '1.0.70' })).toBe('已升级到 1.0.70，插件已重启');
  expect(cliUpgradeLabel({ state: 'failed' })).toContain('升级失败');
  expect(cliUpgradeLabel(null)).toBe('');
});
