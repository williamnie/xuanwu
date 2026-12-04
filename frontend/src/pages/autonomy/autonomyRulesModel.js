// TD-5 第 7 节 / TD-3：设置 · 高级 · 安全与权限 · 放权规则表的纯函数模型。

import { RULE_MODE_OPTIONS, ruleScopeText, ruleTitle } from '../source-plugins/sourcePluginsModel.js';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

export { RULE_MODE_OPTIONS, ruleScopeText, ruleTitle };

/** 用户说「以后这种你直接做」记下的长期交代（ADR-XW-0103 §7.4）。 */
export const STANDING_MODE_OPTIONS = [
  ['auto', tx('s.autonomy.standing.auto')], ['ask', tx('s.autonomy.standing.ask')], ['ignore', tx('s.autonomy.standing.ignore')],
];

/** 动作类型的中文名（未登记的保留英文原文，spec 第 8 节）。 */
const ACTION_LABELS = {
  'reminder.create': tx('s.autonomy.autonomyRulesModel.1'),
  'issue.create': tx('s.autonomy.autonomyRulesModel.2'),
  'message.reply_send': tx('s.autonomy.autonomyRulesModel.3'),
  'message.reply_draft': tx('s.autonomy.autonomyRulesModel.4'),
};

export function actionLabel(actionType) {
  return ACTION_LABELS[actionType] || actionType || '';
}

/** 表格行：显式规则（用户写过的）排前，其余按来源、动作、范围排。 */
export function autonomyRuleRows(rules = []) {
  const order = { chat: 0, person: 1, source: 2 };
  return [...rules].sort((a, b) =>
    Number(Boolean(b.explicit)) - Number(Boolean(a.explicit))
    || String(a.source).localeCompare(String(b.source))
    || String(a.action_type).localeCompare(String(b.action_type))
    || (order[a.scope_kind] ?? 9) - (order[b.scope_kind] ?? 9)
    || Number(a.id) - Number(b.id));
}

export function lastRunText(rule) {
  return timeText(rule?.last_auto_at);
}

export function timeText(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}

/** 设置表单草稿（总开关、每日上限）。 */
export function settingsDraft(settings) {
  return { enabled: settings?.enabled !== false, daily_cap: String(settings?.daily_cap ?? 'unlimited') };
}

/** 校验并生成 PUT 载荷；只发本页管理的两个字段，其他设置（提示阈值、时区）保持不变。 */
export function settingsPayload(draft) {
  const raw = String(draft?.daily_cap ?? '').trim();
  if (raw === 'unlimited') return { payload: { enabled: Boolean(draft.enabled), daily_cap: null } };
  const cap = Number(raw);
  if (raw === '' || !Number.isInteger(cap) || cap < 0 || cap > 1000) return { error: tx('s.autonomy.autonomyRulesModel.5') };
  return { payload: { enabled: Boolean(draft.enabled), daily_cap: cap } };
}

export function settingsDirty(draft, settings) {
  const base = settingsDraft(settings);
  return Boolean(settings) && (base.enabled !== Boolean(draft?.enabled) || base.daily_cap !== String(draft?.daily_cap ?? '').trim());
}

/** "全部改回问我"会影响的规则数（当前为 auto 的）。 */
export function autoRuleCount(rules = []) {
  return rules.filter(rule => rule.mode === 'auto').length;
}

/** 合并 PATCH 返回的单条规则。 */
export function replaceRule(rules, next) {
  return next?.id ? rules.map(rule => (rule.id === next.id ? { ...rule, ...next } : rule)) : rules;
}
