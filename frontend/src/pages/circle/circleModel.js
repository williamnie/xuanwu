import { PROFILE_FIELDS, valueLines } from '../assistant/projectProfileModel.js';

// 圈子的纯逻辑：把名片读成一段介绍，猜的部分标出来。

/** 介绍里按这个顺序读：是什么之后依次是称呼、环境、人、要注意的、域名、仓库。 */
const INTRO_ROWS = [
  { id: 'aliases', label: '大家叫它' },
  { id: 'environments', label: '环境与部署' },
  { id: 'people', label: '相关的人' },
  { id: 'notes', label: '要注意' },
  { id: 'domains', label: '域名' },
  { id: 'repo_url', label: '仓库' },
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
  return `Pi 建议把「${fieldLabel(id)}」改成：${valueLines(fieldKind(id), suggestion.value).join('、') || '（空）'}`;
}

const STATUS_LABELS = { triage: '待开始', todo: '排队中', in_progress: '进行中', needs_user: '等你', done: '完成', failed: '失败', cancelled: '取消' };

export function recentLine(issue) {
  return `#${issue.id} ${issue.title}（${STATUS_LABELS[issue.status] || issue.status}）`;
}

export function batchLine(batch, needing) {
  if (batch?.running) return `正在给项目写介绍（${batch.done} / ${batch.total}）…`;
  if (needing > 0) return `还有 ${needing} 个项目没有介绍。我从仓库、Codex / Claude 的记忆和消息里一次写好，你再看哪里不对。`;
  return '';
}

export function personLine(person) {
  const parts = [person.source];
  if (person.chats) parts.push(`${person.chats} 个会话`);
  if (person.messages) parts.push(`${person.messages} 条消息`);
  return parts.join(' · ');
}

const TIER_LABELS = { triage: '他的消息我都会过一遍', context_only: '只当背景看', excluded: '不看他的消息' };

export function tierLine(tier) {
  return TIER_LABELS[tier] || '';
}

/** 圈子 · 人的左栏分组（personal-agent-experience 10.5），按这个顺序。 */
export const PERSON_GROUPS = [
  ['frequent', '本周常找你'],
  ['team', '同部门'],
  ['other_department', '跨部门'],
  ['other', '其他'],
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
