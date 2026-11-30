import { withAppTimeZone } from '../../utils/appTime.js';
// TD-5 第 4 节 / TD-2：来源插件设置的纯函数模型。组件只做渲染；取值、映射、草稿与提交载荷都在这里。

/** 详情抽屉的四个 Tab（TD-5 4.2）。 */
export const PLUGIN_TABS = [
  ['overview', '概览', 'OVERVIEW'],
  ['settings', '设置', 'SETTINGS'],
  ['chats', '会话', 'CHATS'],
  ['rules', '授权', 'RULES'],
];

/** 健康五态（TD-2 7.3）→ status-dot（spec 5.5）。插件健康不是"运行中"任务，不脉冲。 */
const HEALTH_VIEWS = {
  healthy: { label: 'HEALTHY', text: '正常', tone: 'success' },
  degraded: { label: 'DEGRADED', text: '降级', tone: 'warning' },
  disconnected: { label: 'DISCONNECTED', text: '断开，等待重启', tone: 'warning' },
  failed: { label: 'FAILED', text: '已停止', tone: 'error' },
  disabled: { label: 'DISABLED', text: '未启用', tone: 'muted' },
};

const FAIL_REASONS = {
  circuit_open: '1 小时内重启次数过多，已熔断',
  auth_required: '未登录或登录已失效',
  self_id_missing: '还没设置"你是谁"：你自己发的消息会被当成别人发的，去设置里选一下',
  settings_missing: '有必填设置没填',
  requires_missing: '依赖程序缺失',
  plugin_missing: '插件文件已不在目录里',
  start_failed: '启动失败',
};

export const SELF_ID_HINT = '本人 ID（用于识别你自己发的消息）';
export const RESTART_NOTICE = '设置已保存，插件正在运行，重启后生效';

/** 放权模式（TD-3）。 */
export const RULE_MODE_OPTIONS = [
  ['ask', '问我'],
  ['auto', '自动'],
  ['deny', '禁止'],
];

const SCOPE_LABELS = { chat: '会话', person: '人', source: '整个来源' };

export function healthView(plugin) {
  const state = plugin?.health?.state || 'disabled';
  return HEALTH_VIEWS[state] || { label: String(state).toUpperCase(), text: state, tone: 'muted' };
}

/** 来源：CATALOG（随程序发布的官方插件）/ LOCAL（本地插件，未经审查，warning pill）。 */
export function originView(plugin) {
  return plugin?.origin === 'local'
    ? { label: 'LOCAL', tone: 'warning', title: '本地插件，未经审查' }
    : { label: 'CATALOG', tone: 'muted', title: '官方插件' };
}

export function versionLabel(plugin) {
  const version = plugin?.version ? `v${plugin.version}` : '';
  if (plugin?.installed_version && plugin.installed_version !== plugin.version) return `${version} · 已装 v${plugin.installed_version}`;
  return version;
}

/** "依赖 / 授权"列：依赖缺失、未登录时给出原因；没有问题返回 ''。checks 是现场检测结果（可无）。 */
export function pluginIssue(plugin, checks = null) {
  if (!plugin) return '';
  if (plugin.plugin_missing) return FAIL_REASONS.plugin_missing;
  const missing = checks?.requires_missing ?? [];
  if (missing.length > 0) return `缺少依赖：${missing.join('、')}`;
  if (checks?.auth?.status === 'unauthorized') return '未登录';
  const reason = plugin.health?.reason || '';
  // 进程正常但必填设置没填（典型是本人 ID）：也要在列表上说出来，不然只看到"降级"。
  if (reason === 'self_id_missing' || reason === 'settings_missing') return FAIL_REASONS[reason];
  if (plugin.health?.state === 'failed' && reason) {
    if (reason === 'requires_missing') return plugin.health.last_error || FAIL_REASONS.requires_missing;
    return FAIL_REASONS[reason] || reason;
  }
  if (!plugin.installed) return '未安装';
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
  return update ? `${update.bin} 有新版本 ${update.latest}` : '';
}

export function cliUpgradeLabel(upgrade) {
  if (!upgrade) return '';
  if (upgrade.state === 'running') return '升级中…';
  if (upgrade.state === 'succeeded') return `已升级到 ${upgrade.to || '新版本'}，插件已重启`;
  return '升级失败，看下面的输出';
}

/** 是否该显示"登录"入口。 */
export function needsLogin(plugin, checks = null) {
  if (!plugin?.auth?.login) return false;
  return checks?.auth?.status === 'unauthorized' || plugin.health?.reason === 'auth_required';
}

export function authStatusText(plugin, checks) {
  if (!plugin?.auth?.check && !plugin?.auth?.login) return '不需要登录';
  if (!checks) return '未检测';
  if (checks.auth?.status === 'authorized') return '已登录';
  if (checks.auth?.status === 'unauthorized') return '未登录';
  return '不需要登录';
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
    .map(gap => `${formatTime(gap.start)} – ${gap.end ? formatTime(gap.end) : '至今'} 可能漏收${gap.abandoned ? '（补拉已放弃）' : ''}`);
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
      if (!plugin.secrets?.[setting.key]?.configured && !String(draft.secrets[setting.key] || '').trim()) errors[setting.key] = '必填';
      continue;
    }
    const value = draft.values[setting.key];
    if ((Array.isArray(value) && value.length === 0) || (typeof value === 'string' && value.trim() === '')) errors[setting.key] = '必填';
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
  return plugin?.secrets?.[setting.key]?.configured ? '已配置，留空不覆盖' : '未配置';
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
