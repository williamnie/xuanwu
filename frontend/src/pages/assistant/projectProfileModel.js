import { tx } from '../../i18n/tx.js';
// TD-10：项目名片的展示与编辑（纯函数）。列表字段编辑时一行一项；环境与人用"|"分隔。
export const PROFILE_FIELDS = [
  { id: 'summary', label: tx('s.assistant.projectProfileModel.1'), kind: 'text', hint: tx('s.assistant.projectProfileModel.2') },
  { id: 'aliases', label: tx('s.assistant.projectProfileModel.3'), kind: 'list', hint: tx('s.assistant.projectProfileModel.4') },
  { id: 'repo_url', label: tx('s.assistant.projectProfileModel.5'), kind: 'text', hint: tx('s.assistant.projectProfileModel.6') },
  { id: 'domains', label: tx('s.assistant.projectProfileModel.7'), kind: 'list', hint: tx('s.assistant.projectProfileModel.8') },
  { id: 'environments', label: tx('s.assistant.projectProfileModel.9'), kind: 'environments', hint: tx('s.assistant.projectProfileModel.10') },
  { id: 'people', label: tx('s.assistant.projectProfileModel.11'), kind: 'people', hint: tx('s.assistant.projectProfileModel.12') },
  { id: 'notes', label: tx('s.assistant.projectProfileModel.13'), kind: 'text', hint: tx('s.assistant.projectProfileModel.14') },
];

export function fieldStatus(state) {
  if (!state || isEmpty(state.value)) return { label: tx('s.assistant.projectProfileModel.15'), tone: 'muted' };
  if (state.confirmed) return { label: state.origin === 'user' ? tx('s.assistant.projectProfileModel.16') : tx('s.assistant.projectProfileModel.17'), tone: 'success' };
  return { label: tx('s.assistant.projectProfileModel.18'), tone: 'warning' };
}

export function isEmpty(value) {
  return Array.isArray(value) ? value.length === 0 : !String(value || '').trim();
}

export function valueLines(kind, value) {
  if (kind === 'text') return String(value || '').trim() ? [String(value)] : [];
  if (kind === 'list') return (value || []).map(String);
  if (kind === 'environments') return (value || []).map(env => [env.name, env.url, env.deploy].filter(Boolean).join(' · '));
  return (value || []).map(person => (person.role ? tx('s.assistant.projectProfileModel.19', { name: person.name, role: person.role }) : person.name));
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
