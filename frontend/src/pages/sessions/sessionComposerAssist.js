import { tx } from '../../i18n/tx.js';
const MAX_ISSUE_REFERENCES = 12;

export function buildSessionComposerSuggestions({ issues = [], currentProject = null, linkedIssues = [], capabilities = {}, pathReferences = {} } = {}) {
  return [
    buildStatusCommand(linkedIssues),
    buildIssueCommand(currentProject),
    buildRunCommand(linkedIssues),
    ...capabilityRequestSuggestions(capabilities.skills, 'skill'),
    ...capabilityRequestSuggestions(capabilities.plugins, 'plugin'),
    ...pathReferenceSuggestions(pathReferences.files, 'file'),
    ...pathReferenceSuggestions(pathReferences.folders, 'folder'),
    ...issueReferenceSuggestions(issues),
    ...capabilityReferenceSuggestions(capabilities.skills, 'skill'),
    ...capabilityReferenceSuggestions(capabilities.plugins, 'plugin'),
  ];
}

export function issueReferenceText(issue) {
  const id = cleanInline(issue?.id);
  if (!id) return '';
  const title = cleanInline(issue?.title) || 'Untitled issue';
  return `#${id} ${title}`;
}

function buildIssueCommand(currentProject) {
  return {
    id: 'command-issue',
    trigger: '/',
    label: '/issue',
    description: tx('s.sessions.sessionComposerAssist.1'),
    insertText: '',
    command: { name: 'issue', args: issueCommandArgs(currentProject) },
    searchText: tx('s.sessions.sessionComposerAssist.2'),
  };
}

function buildStatusCommand(linkedIssues) {
  return {
    id: 'command-status',
    trigger: '/',
    label: '/status',
    description: tx('s.sessions.sessionComposerAssist.3'),
    insertText: '',
    command: { name: 'status', args: issueArgFromLinked(linkedIssues) },
    searchText: tx('s.sessions.sessionComposerAssist.4'),
  };
}


function buildRunCommand(linkedIssues) {
  return {
    id: 'command-run',
    trigger: '/',
    label: '/run',
    description: tx('s.sessions.sessionComposerAssist.5'),
    insertText: '',
    command: { name: 'run', args: issueArgFromLinked(linkedIssues), requires_confirmation: true },
    searchText: tx('s.sessions.sessionComposerAssist.6'),
  };
}

function issueCommandArgs(currentProject) {
  const id = cleanInline(currentProject?.id);
  return id ? { project_id: id } : {};
}

function issueArgFromLinked(linkedIssues = []) {
  const id = cleanInline(linkedIssues.find((issue) => issue?.id)?.id);
  return id ? { issue_id: Number(id) } : {};
}

function issueReferenceSuggestions(issues) {
  return issues.slice(0, MAX_ISSUE_REFERENCES).map((issue) => ({
    id: `issue-${issue.id}`,
    trigger: '@',
    label: issueReferenceText(issue),
    description: [issue.status, issue.project_id].filter(Boolean).join(' · '),
    insertText: issueReferenceText(issue),
    reference: {
      type: 'issue',
      id: cleanInline(issue.id),
      label: cleanInline(issue.title) || `#${issue.id}`,
      metadata: { project_id: cleanInline(issue.project_id), status: cleanInline(issue.status) },
    },
    searchText: `issue ${issue.id || ''} #${issue.id || ''} ${issue.title || ''} ${issue.status || ''} ${issue.project_id || ''}`,
  }));
}

function capabilityReferenceSuggestions(items = [], type) {
  return capabilityItems(items).map((item) => ({
    id: `${type}-${item.name}`,
    trigger: '@',
    label: `@${type} ${item.name}`,
    description: capabilityDescription(item, tx('s.sessions.sessionComposerAssist.7')),
    insertText: '',
    reference: capabilityReference(item, type, 'context'),
    searchText: capabilitySearchText(item, type),
  }));
}

function pathReferenceSuggestions(items = [], type) {
  return pathReferenceItems(items).map((item) => ({
    id: `${type}-${item.path}`,
    trigger: '@',
    label: `@${type} ${item.path}`,
    description: pathReferenceDescription(item, type),
    insertText: '',
    reference: pathReference(item, type),
    searchText: `${type} @${type} ${item.path}`,
  }));
}

function pathReference(item, type) {
  const metadata = type === 'folder'
    ? { file_count: Number(item.file_count || 0) }
    : { size_bytes: Number(item.size_bytes || 0) };
  return { type, path: cleanInline(item.path), label: cleanInline(item.path), metadata };
}

function pathReferenceItems(items = []) {
  return Array.isArray(items) ? items.filter((item) => cleanInline(item?.path)).slice(0, 40) : [];
}

function pathReferenceDescription(item, type) {
  if (type === 'folder') return tx('s.sessions.sessionComposerAssist.8', { Number: Number(item.file_count || 0) });
  return `${Number(item.size_bytes || 0)} bytes`;
}

function capabilityRequestSuggestions(items = [], type) {
  return capabilityItems(items).map((item) => ({
    id: `command-${type}-${item.name}`,
    trigger: '/',
    label: `/${type} ${item.name}`,
    description: capabilityRequestDescription(item),
    insertText: '',
    reference: capabilityReference(item, type, 'request'),
    searchText: tx('s.sessions.sessionComposerAssist.9', { type, name: item.name, value: item.summary || '' }),
  }));
}

function capabilityReference(item, type, intent) {
  return {
    type,
    name: cleanInline(item.name),
    label: cleanInline(item.name),
    metadata: { summary: cleanInline(item.summary), intent },
  };
}

function capabilityItems(items = []) {
  return Array.isArray(items) ? items.filter((item) => cleanInline(item?.name)).slice(0, 12) : [];
}

function capabilityDescription(item, fallback) {
  return cleanInline(item.summary) || fallback;
}

function capabilityRequestDescription(item) {
  const summary = cleanInline(item.summary);
  return summary ? tx('s.sessions.sessionComposerAssist.10', { summary }) : tx('s.sessions.sessionComposerAssist.11');
}

function capabilitySearchText(item, type) {
  return `${type} @${type} ${item.name || ''} ${item.summary || ''}`;
}

function cleanInline(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}
