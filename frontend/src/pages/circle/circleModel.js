import { PROFILE_FIELDS, valueLines } from '../assistant/projectProfileModel.js';
import { tx } from '../../i18n/tx.js';

// 圈子的纯逻辑：把名片读成一段介绍，猜的部分标出来。

/** 介绍里按这个顺序读：是什么之后依次是称呼、环境、人、要注意的、域名、仓库。 */
const INTRO_ROWS = [
  { id: 'aliases', label: tx('s.circle.circleModel.1') },
  { id: 'environments', label: tx('s.circle.circleModel.2') },
  { id: 'people', label: tx('s.circle.circleModel.3') },
  { id: 'notes', label: tx('s.circle.circleModel.4') },
  { id: 'domains', label: tx('s.circle.circleModel.5') },
  { id: 'repo_url', label: tx('s.circle.circleModel.6') },
];

export function fieldKind(id) {
  return PROFILE_FIELDS.find(field => field.id === id)?.kind || 'text';
}

export function fieldLabel(id) {
  return PROFILE_FIELDS.find(field => field.id === id)?.label || id;
}

/** 一张名片读成：简介 + 若干行；每行带"是不是猜的"。空字段不出现。 */
export function introOf(project) {
  const fields = project?.fields || {};
  const guessed = new Set(project?.guessed || []);
  const summary = String(fields.summary?.value || '').trim();
  return {
    summary,
    summaryGuessed: guessed.has('summary'),
    rows: INTRO_ROWS.map(row => ({ ...row, lines: valueLines(fieldKind(row.id), fields[row.id]?.value), guessed: guessed.has(row.id) }))
      .filter(row => row.lines.length > 0),
  };
}

export function suggestionLine(project, id) {
  const suggestion = project?.fields?.[id]?.suggestion;
  if (!suggestion) return '';
  return tx('s.circle.circleModel.9', { fieldLabel: fieldLabel(id), value: valueLines(fieldKind(id), suggestion.value).join(tx('s.circle.circleModel.7')) || tx('s.circle.circleModel.8') });
}

const STATUS_LABELS = { triage: tx('s.circle.circleModel.10'), todo: tx('s.circle.circleModel.11'), in_progress: tx('s.circle.circleModel.12'), needs_user: tx('s.circle.circleModel.13'), done: tx('s.circle.circleModel.14'), failed: tx('s.circle.circleModel.15'), cancelled: tx('s.circle.circleModel.16') };

export function recentLine(issue) {
  return tx('s.circle.circleModel.17', { id: issue.id, title: issue.title, value: STATUS_LABELS[issue.status] || issue.status });
}

export function batchLine(batch, needing) {
  if (batch?.running) return tx('s.circle.circleModel.18', { done: batch.done, total: batch.total });
  if (needing > 0) return tx('s.circle.circleModel.19', { needing });
  return '';
}

export function personLine(person) {
  const parts = [person.source];
  if (person.chats) parts.push(tx('s.circle.circleModel.20', { chats: person.chats }));
  if (person.messages) parts.push(tx('s.circle.circleModel.21', { messages: person.messages }));
  return parts.join(' · ');
}

const TIER_LABELS = { triage: tx('s.circle.circleModel.22'), context_only: tx('s.circle.circleModel.23'), excluded: tx('s.circle.circleModel.24') };

export function tierLine(tier) {
  return TIER_LABELS[tier] || '';
}

/** 圈子 · 人的左栏分组（personal-agent-experience 10.5），按这个顺序。 */
export const PERSON_GROUPS = [
  ['frequent', tx('s.circle.circleModel.25')],
  ['team', tx('s.circle.circleModel.26')],
  ['other_department', tx('s.circle.circleModel.27')],
  ['other', tx('s.circle.circleModel.28')],
];

export function groupPeople(people) {
  return PERSON_GROUPS
    .map(([id, label]) => ({ id, label, people: (people || []).filter(person => (person.group || 'other') === id) }))
    .filter(group => group.people.length > 0);
}

export function personKey(person) {
  return `${person.source}:${person.person_key}`;
}

/** 名字下面一行：职位 · 部门 · 和你的关系；通讯录还没查到时只写来源。 */
export function orgLine(person) {
  const parts = [person.title, ...(person.departments || []).slice(0, 2), person.relation_label].filter(Boolean);
  return parts.length ? parts.join(' · ') : personLine(person);
}

/** 左栏每人下面的一句：最近在聊的第一件事，或者最近联系时间。 */
export function personHint(person) {
  return person.topics?.[0]?.text || '';
}
