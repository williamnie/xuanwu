import { withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';
// TD-5 第 4 节 / TD-2：来源插件设置的纯函数模型。组件只做渲染；取值、映射、草稿与提交载荷都在这里。

/** 详情抽屉的四个 Tab（TD-5 4.2）。 */
export const PLUGIN_TABS = [
  ['overview', tx('s.source-plugins.sourcePluginsModel.1'), 'OVERVIEW'],
  ['settings', tx('s.source-plugins.sourcePluginsModel.2'), 'SETTINGS'],
  ['chats', tx('s.source-plugins.sourcePluginsModel.3'), 'CHATS'],
  ['rules', tx('s.source-plugins.sourcePluginsModel.4'), 'RULES'],
];

/** 健康五态（TD-2 7.3）→ status-dot（spec 5.5）。插件健康不是"运行中"任务，不脉冲。 */
const HEALTH_VIEWS = {
  healthy: { label: 'HEALTHY', text: tx('s.source-plugins.sourcePluginsModel.5'), tone: 'success' },
  degraded: { label: 'DEGRADED', text: tx('s.source-plugins.sourcePluginsModel.6'), tone: 'warning' },
  disconnected: { label: 'DISCONNECTED', text: tx('s.source-plugins.sourcePluginsModel.7'), tone: 'warning' },
  failed: { label: 'FAILED', text: tx('s.source-plugins.sourcePluginsModel.8'), tone: 'error' },
  disabled: { label: 'DISABLED', text: tx('s.source-plugins.sourcePluginsModel.9'), tone: 'muted' },
};

const FAIL_REASONS = {
  circuit_open: tx('s.source-plugins.sourcePluginsModel.10'),
  auth_required: tx('s.source-plugins.sourcePluginsModel.11'),
  self_id_missing: tx('s.source-plugins.sourcePluginsModel.12'),
  settings_missing: tx('s.source-plugins.sourcePluginsModel.13'),
  requires_missing: tx('s.source-plugins.sourcePluginsModel.14'),
  plugin_missing: tx('s.source-plugins.sourcePluginsModel.15'),
  start_failed: tx('s.source-plugins.sourcePluginsModel.16'),
};

export const SELF_ID_HINT = tx('s.source-plugins.sourcePluginsModel.17');
export const RESTART_NOTICE = tx('s.source-plugins.sourcePluginsModel.18');

/** 放权模式（TD-3）。 */
export const RULE_MODE_OPTIONS = [
  ['ask', tx('s.source-plugins.sourcePluginsModel.19')],
  ['auto', tx('s.source-plugins.sourcePluginsModel.20')],
  ['deny', tx('s.source-plugins.sourcePluginsModel.21')],
];

const SCOPE_LABELS = { chat: tx('s.source-plugins.sourcePluginsModel.3'), person: tx('s.source-plugins.sourcePluginsModel.22'), source: tx('s.source-plugins.sourcePluginsModel.23') };

export function healthView(plugin) {
  const state = plugin?.health?.state || 'disabled';
  return HEALTH_VIEWS[state] || { label: String(state).toUpperCase(), text: state, tone: 'muted' };
}

/** 来源：CATALOG（随程序发布的官方插件）/ LOCAL（本地插件，未经审查，warning pill）。 */
export function originView(plugin) {
  return plugin?.origin === 'local'
    ? { label: 'LOCAL', tone: 'warning', title: tx('s.source-plugins.sourcePluginsModel.24') }
    : { label: 'CATALOG', tone: 'muted', title: tx('s.source-plugins.sourcePluginsModel.25') };
}

export function versionLabel(plugin) {
  const version = plugin?.version ? `v${plugin.version}` : '';
  if (plugin?.installed_version && plugin.installed_version !== plugin.version) return tx('s.source-plugins.sourcePluginsModel.26', { version, installed_version: plugin.installed_version });
  return version;
}

/** "依赖 / 授权"列：依赖缺失、未登录时给出原因；没有问题返回 ''。checks 是现场检测结果（可无）。 */
export function pluginIssue(plugin, checks = null) {
  if (!plugin) return '';
  if (plugin.plugin_missing) return FAIL_REASONS.plugin_missing;
  const missing = checks?.requires_missing ?? [];
  if (missing.length > 0) return tx('s.source-plugins.sourcePluginsModel.28', { value: missing.join(tx('s.source-plugins.sourcePluginsModel.27')) });
  if (checks?.auth?.status === 'unauthorized') return tx('s.source-plugins.sourcePluginsModel.29');
  const reason = plugin.health?.reason || '';
  // 进程正常但必填设置没填（典型是本人 ID）：也要在列表上说出来，不然只看到"降级"。
  if (reason === 'self_id_missing' || reason === 'settings_missing') return FAIL_REASONS[reason];
  if (plugin.health?.state === 'failed' && reason) {
    if (reason === 'requires_missing') return plugin.health.last_error || FAIL_REASONS.requires_missing;
    return FAIL_REASONS[reason] || reason;
  }
  if (!plugin.installed) return tx('s.source-plugins.sourcePluginsModel.30');
  return '';
}

// ---------- 依赖程序新版本 ----------

/** 一个依赖程序的版本检测结果：现场检测（checks.updates）优先，否则用列表里缓存的结果。 */
export function cliUpdateFor(plugin, checks, bin) {
  const fresh = checks?.updates?.find(item => item.bin === bin);
  if (fresh) return fresh;
  return plugin?.requires?.find(item => item.bin === bin)?.update || null;
}

/** 列表"依赖 / 授权"列在没有别的问题时提示新版本。 */
export function cliUpdateNotice(plugin) {
  const update = (plugin?.requires || []).map(item => item.update).find(item => item?.available);
  return update ? tx('s.source-plugins.sourcePluginsModel.31', { bin: update.bin, latest: update.latest }) : '';
}

export function cliUpgradeLabel(upgrade) {
  if (!upgrade) return '';
  if (upgrade.state === 'running') return tx('s.source-plugins.sourcePluginsModel.32');
  if (upgrade.state === 'succeeded') return tx('s.source-plugins.sourcePluginsModel.34', { value: upgrade.to || tx('s.source-plugins.sourcePluginsModel.33') });
  return tx('s.source-plugins.sourcePluginsModel.35');
}

/** 是否该显示"登录"入口。 */
export function needsLogin(plugin, checks = null) {
  if (!plugin?.auth?.login) return false;
  return checks?.auth?.status === 'unauthorized' || plugin.health?.reason === 'auth_required';
}

export function authStatusText(plugin, checks) {
  if (!plugin?.auth?.check && !plugin?.auth?.login) return tx('s.source-plugins.sourcePluginsModel.36');
  if (!checks) return tx('s.source-plugins.sourcePluginsModel.37');
  if (checks.auth?.status === 'authorized') return tx('s.source-plugins.sourcePluginsModel.38');
  if (checks.auth?.status === 'unauthorized') return tx('s.source-plugins.sourcePluginsModel.29');
  return tx('s.source-plugins.sourcePluginsModel.36');
}

/** 启停开关的下一步动作：未安装 → 安装后启用。 */
export function toggleAction(plugin, nextEnabled) {
  if (!nextEnabled) return ['disable'];
  return plugin?.installed ? ['enable'] : ['install', 'enable'];
}

/** 断档提示（TD-2 7.4）：未补齐的区间（gap_json：start / end / abandoned）。end 为空表示还没恢复。 */
export function gapNotices(plugin, formatTime = defaultTime) {
  return (plugin?.gaps || [])
    .filter(gap => gap && typeof gap === 'object' && gap.start)
    .map(gap => tx('s.source-plugins.sourcePluginsModel.41', { formatTime: formatTime(gap.start), value: gap.end ? formatTime(gap.end) : tx('s.source-plugins.sourcePluginsModel.39'), value2: gap.abandoned ? tx('s.source-plugins.sourcePluginsModel.40') : '' }));
}

function defaultTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', withAppTimeZone({ hour12: false }));
}

// ---------- 设置表单 ----------

export function isSecret(setting) {
  return setting?.type === 'secret';
}

export function settingLabel(setting) {
  return setting?.role === 'self_id' ? `${setting.label} · ${SELF_ID_HINT}` : setting?.label || setting?.key || '';
}

/** 表单草稿：非秘密取已保存值或默认值；secret 一律空串（只写不回显）。 */
export function settingsDraft(plugin) {
  const values = {};
  const secrets = {};
  for (const setting of plugin?.settings || []) {
    if (isSecret(setting)) {
      secrets[setting.key] = '';
      continue;
    }
    const saved = plugin.values?.[setting.key];
    const value = saved !== undefined ? saved : setting.default;
    values[setting.key] = normalizeValue(setting, value);
  }
  return { values, secrets };
}

function normalizeValue(setting, value) {
  if (setting.type === 'bool') return value === true;
  if (setting.type === 'list' || setting.type === 'multi') return Array.isArray(value) ? value.map(String) : [];
  return typeof value === 'string' ? value : '';
}

/** list 类型用多行文本编辑：一行一项。 */
export function listToText(list) {
  return (list || []).join('\n');
}

export function textToList(text) {
  return String(text || '').split(/[\n,]/).map(item => item.trim()).filter(Boolean);
}

export function toggleMultiValue(list, option, checked) {
  const current = new Set(list || []);
  if (checked) current.add(option);
  else current.delete(option);
  return [...current];
}

/** 前端校验：必填项。secret 必填时，已配置即可留空。 */
export function validateSettingsDraft(plugin, draft) {
  const errors = {};
  for (const setting of plugin?.settings || []) {
    if (!setting.required) continue;
    if (isSecret(setting)) {
      if (!plugin.secrets?.[setting.key]?.configured && !String(draft.secrets[setting.key] || '').trim()) errors[setting.key] = tx('s.source-plugins.sourcePluginsModel.42');
      continue;
    }
    const value = draft.values[setting.key];
    if ((Array.isArray(value) && value.length === 0) || (typeof value === 'string' && value.trim() === '')) errors[setting.key] = tx('s.source-plugins.sourcePluginsModel.42');
  }
  return errors;
}

/** PUT /settings 载荷：非秘密全量；secret 只带填了的（留空 = 保留当前凭据）。 */
export function settingsPayload(plugin, draft) {
  const values = {};
  const secrets = {};
  for (const setting of plugin?.settings || []) {
    if (isSecret(setting)) {
      const value = String(draft.secrets[setting.key] || '');
      if (value.trim() !== '') secrets[setting.key] = value;
    } else if (setting.key in draft.values) {
      const value = draft.values[setting.key];
      values[setting.key] = setting.type === 'text' ? String(value).trim() : value;
    }
  }
  return Object.keys(secrets).length > 0 ? { values, secrets } : { values };
}

export function secretPlaceholder(plugin, setting) {
  return plugin?.secrets?.[setting.key]?.configured ? tx('s.source-plugins.sourcePluginsModel.43') : tx('s.source-plugins.sourcePluginsModel.44');
}

// ---------- 会话 Tab ----------

export function toggleSelection(selected, id, checked) {
  const next = new Set(selected);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

export function allSelected(chats, selected) {
  return chats.length > 0 && chats.every(chat => selected.has(chat.id));
}

/** 批量改档位时真正需要写的会话（已经是该覆盖值的跳过）。 */
export function batchTierTargets(chats, selected, tier) {
  const override = tier || null;
  return chats.filter(chat => selected.has(chat.id) && (chat.tier?.override || null) !== override).map(chat => chat.id);
}

export function personTitle(person) {
  return person?.display_name || person?.person_key || '';
}

// ---------- 授权 Tab ----------

export function ruleScopeText(rule) {
  const scope = SCOPE_LABELS[rule?.scope_kind] || rule?.scope_kind || '';
  return rule?.scope_kind === 'source' || !rule?.scope_key ? scope : `${scope} · ${rule.scope_key}`;
}

export function ruleTitle(rule) {
  return rule?.label || rule?.action_type || '';
}

/** 合并列表里一个插件的更新（接口返回的新视图）。 */
export function replacePlugin(plugins, next) {
  if (!next?.id) return plugins;
  return plugins.some(plugin => plugin.id === next.id)
    ? plugins.map(plugin => plugin.id === next.id ? next : plugin)
    : [...plugins, next];
}

/** 选中一个本人候选后的字段值：text 直接替换，list 追加（不重复）。 */
export function selfIdValue(setting, value, key) {
  if (setting.type !== 'list') return key;
  const current = Array.isArray(value) ? value : [];
  return current.includes(key) ? current : [...current, key];
}
