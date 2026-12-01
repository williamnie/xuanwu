import { tx } from '../../i18n/tx.js';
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
  if (candidate?.kind === 'revision') return tx('s.skills.businessSkillsModel.1');
  return candidate?.origin === 'discovery' ? tx('s.skills.businessSkillsModel.2') : tx('s.skills.businessSkillsModel.3');
}

export function candidateStatusLabel(candidate) {
  return ({ draft: tx('s.skills.businessSkillsModel.4'), kept: tx('s.skills.businessSkillsModel.5'), deleted: tx('s.skills.businessSkillsModel.6'), archived: tx('s.skills.businessSkillsModel.7') })[candidate?.status] || candidate?.status || '';
}

/** 规则等级：L1 每次问、L2 直接办、off 不办。 */
export function ruleLevelLabel(rule) {
  return ({ L2: tx('s.skills.businessSkillsModel.8'), L1: tx('s.skills.businessSkillsModel.9'), off: tx('s.skills.businessSkillsModel.10') })[rule?.level] || tx('s.skills.businessSkillsModel.9');
}

export function ruleScopeLabel(rule) {
  const scope = ({ chat: tx('s.skills.businessSkillsModel.11'), person: tx('s.skills.businessSkillsModel.12'), source: tx('s.skills.businessSkillsModel.13') })[rule?.scope_kind] || rule?.scope_kind || '';
  return [scope, rule?.label].filter(Boolean).join(' · ');
}

export function triggerLabel(trigger) {
  const people = (trigger?.people || []).map(person => person.label || person.sender_key);
  const chats = (trigger?.chats || []).map(chat => chat.label || tx('s.skills.businessSkillsModel.14', { id: chat.id }));
  return [...people, ...chats].join(tx('s.skills.businessSkillsModel.15')) || '—';
}

export function commandLabel(command) {
  return `${(command?.argv || []).join(' ')}${command?.cwd ? tx('s.skills.businessSkillsModel.16', { cwd: command.cwd }) : ''}`;
}

export function lastRunLabel(settings, format) {
  if (!settings?.last_run_at) return tx('s.skills.businessSkillsModel.17');
  return tx('s.skills.businessSkillsModel.18', { format: format(settings.last_run_at) });
}
