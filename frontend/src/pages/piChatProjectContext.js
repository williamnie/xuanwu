import { tx } from '../i18n/tx.js';
export function promptWithProjectContext(text, project) {
  if (!project?.id) return text;
  return [
    tx('s.piChatProjectContext.1', { id: project.id, value: project.name || project.id }),
    tx('s.piChatProjectContext.3', { value: project.cwd || tx('s.piChatProjectContext.2') }),
    '',
    text
  ].join('\n');
}

export function piChatMessageWithProjectContext(text, project) {
  return {
    prompt: promptWithProjectContext(text, project),
    ...(project?.id ? {
      target_project_id: project.id,
      target_project_source: 'request_project',
    } : {}),
  };
}

export function projectFromPrompt(text, projects = []) {
  const body = String(text || '').toLowerCase();
  const items = Array.isArray(projects) ? projects.filter((project) => project?.id) : [];
  return items
    .slice()
    .sort((left, right) => String(right.id).length - String(left.id).length)
    .find((project) => projectMentionTokens(project).some((token) => body.includes(token))) || null;
}

export function referenceKey(reference) {
  return `${reference?.type || ''}:${reference?.id || ''}`;
}

export function cleanProjectText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function projectMentionTokens(project) {
  const id = cleanProjectText(project.id).toLowerCase();
  const name = cleanProjectText(project.name).toLowerCase();
  return [`@${id}`, `@project:${id}`, `@project ${id}`, name && !name.includes(' ') ? `@${name}` : ''].filter(Boolean);
}
