// ADR-XW-0101：业务技能面板的纯数据转换。

export const DISCOVERY_INTERVALS = [1, 2, 3, 7];

/** 候选按状态分三组：待你决定、已留下、已归档或删除（可找回）。 */
export function groupCandidates(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  return {
    pending: list.filter(item => item.status === 'draft' && item.proposal_status === 'proposed'),
    kept: list.filter(item => item.status === 'kept'),
    closed: list.filter(item => item.status === 'archived' || item.status === 'deleted'),
  };
}

export function candidateOriginLabel(candidate) {
  if (candidate?.kind === 'revision') return '修订';
  return candidate?.origin === 'discovery' ? '玄武总结' : '对话里总结';
}

export function candidateStatusLabel(candidate) {
  return ({ draft: '待你决定', kept: '已留下', deleted: '已删除', archived: '已归档' })[candidate?.status] || candidate?.status || '';
}

/** 规则等级：L1 每次问、L2 直接办、off 不办。 */
export function ruleLevelLabel(rule) {
  return ({ L2: 'L2 · 直接办', L1: 'L1 · 每次问', off: '不办' })[rule?.level] || 'L1 · 每次问';
}

export function ruleScopeLabel(rule) {
  const scope = ({ chat: '会话', person: '这个人', source: '整个来源' })[rule?.scope_kind] || rule?.scope_kind || '';
  return [scope, rule?.label].filter(Boolean).join(' · ');
}

export function triggerLabel(trigger) {
  const people = (trigger?.people || []).map(person => person.label || person.sender_key);
  const chats = (trigger?.chats || []).map(chat => chat.label || `会话 ${chat.id}`);
  return [...people, ...chats].join('、') || '—';
}

export function commandLabel(command) {
  return `${(command?.argv || []).join(' ')}${command?.cwd ? `  （${command.cwd}）` : ''}`;
}

export function lastRunLabel(settings, format) {
  if (!settings?.last_run_at) return '还没总结过';
  return `上次总结 ${format(settings.last_run_at)}`;
}
