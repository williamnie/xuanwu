// TD-10：项目名片的展示与编辑（纯函数）。列表字段编辑时一行一项；环境与人用"|"分隔。
export const PROFILE_FIELDS = [
  { id: 'summary', label: '简介', kind: 'text', hint: '一句话：这个项目是什么、给谁用' },
  { id: 'aliases', label: '别名', kind: 'list', hint: '大家怎么称呼它，一行一个' },
  { id: 'repo_url', label: '仓库', kind: 'text', hint: '从 git remote 读出' },
  { id: 'domains', label: '域名', kind: 'list', hint: '一行一个，只写域名' },
  { id: 'environments', label: '环境与部署', kind: 'environments', hint: '一行一个：名称 | 地址 | 怎么部署' },
  { id: 'people', label: '相关的人', kind: 'people', hint: '一行一个：名字 | 做什么' },
  { id: 'notes', label: '注意事项', kind: 'text', hint: '派活时值得知道的' },
];

export const CONFIDENCE_LABELS = { high: '把握高', medium: '把握中', low: '把握低' };

export function fieldStatus(state) {
  if (!state || isEmpty(state.value)) return { label: '空', tone: 'muted' };
  if (state.confirmed) return { label: state.origin === 'user' ? '你写的' : '已确认', tone: 'success' };
  return { label: '推断', tone: 'warning' };
}

export function isEmpty(value) {
  return Array.isArray(value) ? value.length === 0 : !String(value || '').trim();
}

export function valueLines(kind, value) {
  if (kind === 'text') return String(value || '').trim() ? [String(value)] : [];
  if (kind === 'list') return (value || []).map(String);
  if (kind === 'environments') return (value || []).map(env => [env.name, env.url, env.deploy].filter(Boolean).join(' · '));
  return (value || []).map(person => (person.role ? `${person.name}（${person.role}）` : person.name));
}

export function valueToInput(kind, value) {
  if (kind === 'text') return String(value || '');
  if (kind === 'list') return (value || []).join('\n');
  if (kind === 'environments') return (value || []).map(env => [env.name, env.url, env.deploy].join(' | ')).join('\n');
  return (value || []).map(person => [person.name, person.role].join(' | ')).join('\n');
}

export function inputToValue(kind, text) {
  const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
  if (kind === 'text') return String(text || '').trim();
  if (kind === 'list') return lines;
  const cells = line => line.split('|').map(cell => cell.trim());
  if (kind === 'environments') return lines.map(line => { const [name = '', url = '', deploy = ''] = cells(line); return { name, url, deploy }; }).filter(env => env.name);
  return lines.map(line => { const [name = '', role = ''] = cells(line); return { name, role }; }).filter(person => person.name);
}

export function evidenceText(evidence) {
  return (evidence || []).map(item => item.label).filter(Boolean).join('、');
}

/** 需要你看一眼的字段数：推断未确认 + 有待处理建议。 */
export function pendingCount(profile) {
  const fields = profile?.fields || {};
  return PROFILE_FIELDS.filter(({ id }) => {
    const state = fields[id];
    return state && ((!state.confirmed && !isEmpty(state.value)) || state.suggestion);
  }).length;
}
