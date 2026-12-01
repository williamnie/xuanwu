import { tx } from '../../i18n/tx.js';
export const RUNNER_COMMANDS = {
  status: {
    name: 'status',
    label: '/status',
    title: tx('s.sessions.sessionCommands.1'),
    actionLabel: tx('s.sessions.sessionCommands.1'),
    description: tx('s.sessions.sessionCommands.2'),
  },
  issue: {
    name: 'issue',
    label: '/issue',
    title: tx('s.sessions.sessionCommands.3'),
    actionLabel: tx('s.sessions.sessionCommands.4'),
    description: tx('s.sessions.sessionCommands.5'),
  },
  run: {
    name: 'run',
    label: '/run',
    title: tx('s.sessions.sessionCommands.6'),
    actionLabel: tx('s.sessions.sessionCommands.7'),
    description: tx('s.sessions.sessionCommands.8'),
    requiresConfirmation: true,
  },
};

export function createSessionCommandState(command) {
  const name = normalizeCommandName(command?.name || command?.type);
  if (!RUNNER_COMMANDS[name]) return null;
  return { name, args: { ...(command.args || {}) }, target: command.target || null };
}

export function clearSessionCommandState() {
  return null;
}

export function commandDefinition(commandState) {
  return RUNNER_COMMANDS[normalizeCommandName(commandState?.name)] || null;
}

export function commandRequiresConfirmation(commandState) {
  return Boolean(commandDefinition(commandState)?.requiresConfirmation);
}

export function commandTargetSummary(commandState, { prompt = '', references = [], linkedIssues = [] } = {}) {
  const issueId = commandIssueId(commandState, { prompt, references, linkedIssues });
  if (!issueId) return tx('s.sessions.sessionCommands.9');
  const issue = [...references, ...linkedIssues].find((item) => String(item?.id) === String(issueId));
  return issue?.label || issue?.title ? `#${issueId} ${issue.label || issue.title}` : `#${issueId}`;
}

export function validateSessionCommand(commandState, context = {}) {
  const name = normalizeCommandName(commandState?.name);
  if (!RUNNER_COMMANDS[name]) return tx('s.sessions.sessionCommands.10');
  if (name === 'run' && !commandIssueId(commandState, context)) {
    return tx('s.sessions.sessionCommands.11');
  }
  if (name === 'issue' && !context.projectId) {
    return tx('s.sessions.sessionCommands.12');
  }
  if (name === 'issue' && !String(context.prompt || '').trim()) {
    return tx('s.sessions.sessionCommands.13');
  }
  return '';
}

export function buildRunnerCommandRequest(commandState, context = {}, { confirmed = false } = {}) {
  const command = buildRunnerCommand(commandState, context, confirmed);
  const payload = { command };
  if (context.sessionId) payload.session_id = String(context.sessionId).trim();
  if (String(context.prompt || '').trim()) payload.prompt = String(context.prompt || '').trim();
  if (Array.isArray(context.references) && context.references.length) payload.references = context.references;
  return payload;
}

function buildRunnerCommand(commandState, context, confirmed) {
  const name = normalizeCommandName(commandState?.name);
  const args = { ...(commandState?.args || {}) };
  const issueId = commandIssueId(commandState, context);
  if (issueId) args.issue_id = Number(issueId);
  if (name === 'issue') applyIssueArgs(args, context);
  if (name === 'run' && confirmed) args.confirmed = true;
  return { name, args };
}

function applyIssueArgs(args, context) {
  const projectId = context.projectId;
  if (projectId) args.project_id = projectId;
  if (context.sessionId) args.source_session_id = context.sessionId;
  if (context.prompt) args.prompt = String(context.prompt).trim();
}

function commandIssueId(commandState, { prompt = '', references = [], linkedIssues = [] } = {}) {
  const explicit = commandState?.args?.issue_id || commandState?.args?.id || commandState?.target?.id;
  if (explicit) return cleanID(explicit);
  const ref = [...(references || []), ...(linkedIssues || [])].find((item) => item?.type === 'issue' || item?.id);
  if (ref?.id) return cleanID(ref.id);
  return cleanID(issueIDFromText(prompt));
}


function issueIDFromText(prompt) {
  const match = String(prompt || '').match(/(?:#|@issue\s+)(\d+)/i);
  return match?.[1] || '';
}

function cleanID(value) {
  const match = String(value || '').trim().match(/^\d+$/);
  return match ? match[0] : '';
}

function normalizeCommandName(value) {
  return String(value || '').replace(/^\//, '').trim().toLowerCase();
}
