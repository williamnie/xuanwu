import { tx } from '../../i18n/tx.js';
export const PROJECT_REQUIRED_MESSAGE = tx('s.sessions.newSessionGuards.1');
export const SESSIONS_UNSUPPORTED_MESSAGE = tx('s.sessions.newSessionGuards.2');

export function canCreateSession({ projectId, cwd, prompt, selectedProject, providerId = '', providerStatus = null, references = [] }) {
  if (!String(prompt || '').trim() && (!Array.isArray(references) || references.length === 0)) {
    return { ok: false, reason: 'empty_prompt' };
  }
  if (!String(projectId || '').trim() || !String(cwd || '').trim()) {
    return { ok: false, reason: 'missing_project', message: PROJECT_REQUIRED_MESSAGE };
  }
  if (!selectedProject) {
    return { ok: false, reason: 'missing_project', message: PROJECT_REQUIRED_MESSAGE };
  }
  if (providerStatus && (providerStatus.ready === false || providerStatus.available === false)) {
    return { ok: false, reason: 'provider_not_ready', message: providerStatus.readiness_reason || tx('s.sessions.newSessionGuards.3', { value: providerId || 'Coding tool' }) };
  }
  const statusCapabilities = Array.isArray(providerStatus?.capabilities) ? providerStatus.capabilities : null;
  if ((statusCapabilities && !statusCapabilities.includes('sessions')) || (!statusCapabilities && selectedProject && !providerSupportsSessions(selectedProject))) {
    return { ok: false, reason: 'unsupported_provider', message: SESSIONS_UNSUPPORTED_MESSAGE };
  }
  return { ok: true };
}

export function readySessionProviders(status) {
  return (Array.isArray(status?.providers) ? status.providers : [])
    .filter((provider) => provider?.ready !== false && provider?.available !== false && provider?.capabilities?.includes('sessions'))
    .map((provider) => ({ id: provider.id, label: provider.label || provider.id, capabilities: provider.capabilities }));
}

export function resolveLastSessionProject(projects, lastProjectId) {
  if (!Array.isArray(projects) || !lastProjectId) return null;
  return projects.find((project) => project.id === lastProjectId && providerSupportsSessions(project)) || null;
}

export function providerSupportsSessions(project) {
  return Array.isArray(project?.provider_capabilities) && project.provider_capabilities.includes('sessions');
}
