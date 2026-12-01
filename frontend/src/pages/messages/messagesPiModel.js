import { tx } from '../../i18n/tx.js';
// 消息页上 Pi 的那部分（docs/design/personal-agent-experience.md 5.4）：结论做到了哪一步、Pi 认识的这个人。纯函数。

const ISSUE_STATUS = { triage: tx('s.messages.messagesPiModel.1'), todo: tx('s.messages.messagesPiModel.2'), in_progress: tx('s.messages.messagesPiModel.3'), needs_user: tx('s.messages.messagesPiModel.4'), done: tx('s.messages.messagesPiModel.5'), failed: tx('s.messages.messagesPiModel.6'), cancelled: tx('s.messages.messagesPiModel.7') };

/** 结论行后面那半句：Pi 做到了哪一步。 */
export function outcomeText(outcome, conclusion) {
  if (!outcome?.state) return '';
  if (outcome.issue) return tx('s.messages.messagesPiModel.8', { id: outcome.issue.id, value: ISSUE_STATUS[outcome.issue.status] || outcome.issue.status });
  switch (outcome.state) {
    case 'waiting': return conclusion === 'reply_draft' ? tx('s.messages.messagesPiModel.9') : tx('s.messages.messagesPiModel.10');
    case 'replied': return tx('s.messages.messagesPiModel.11');
    case 'declined': return tx('s.messages.messagesPiModel.12');
    case 'open': return tx('s.messages.messagesPiModel.13');
    case 'closed': return tx('s.messages.messagesPiModel.14');
    case 'done': return conclusion === 'reminder' ? tx('s.messages.messagesPiModel.15') : tx('s.messages.messagesPiModel.16');
    default: return '';
  }
}

export function outcomeMap(circle) {
  return new Map((circle?.outcomes || []).map(item => [item.decision_id, item]));
}

/** "Pi 认识的 X"里要说的几行。 */
export function personLines(person) {
  if (!person) return [];
  const lines = [];
  if (person.projects?.length) lines.push(tx('s.messages.messagesPiModel.19', { value: person.projects.map(item => (item.role ? tx('s.messages.messagesPiModel.17', { name: item.name, role: item.role }) : item.name)).join(tx('s.messages.messagesPiModel.18')) }));
  if (person.chats || person.messages) lines.push(tx('s.messages.messagesPiModel.20', { chats: person.chats, messages: person.messages }));
  return lines;
}

export const TELL_HINTS = [tx('s.messages.messagesPiModel.21'), tx('s.messages.messagesPiModel.22'), tx('s.messages.messagesPiModel.23')];
