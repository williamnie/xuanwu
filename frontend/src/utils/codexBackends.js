import { tx } from '../i18n/tx.js';
export const CODEX_BACKEND_CHOICES = Object.freeze([
  {
    description: tx('s.utils.codexBackends.1'),
    id: 'cli',
    label: 'Codex CLI',
  },
  {
    description: tx('s.utils.codexBackends.2'),
    id: 'app',
    label: 'Codex App',
  },
]);

export function codexBackendChoices(settings = {}) {
  const selected = settings?.codex_server_mode === 'app' ? 'app' : 'cli';
  return CODEX_BACKEND_CHOICES.map(choice => ({
    ...choice,
    active: choice.id === selected,
    status: choice.id === 'app'
      ? codexAppBackendStatus(settings?.codex_app_status)
      : codexCliBackendStatus(settings?.codex_cli_status),
  }));
}

export function codexBackendUpdatePayload(mode) {
  if (mode !== 'cli' && mode !== 'app') throw new TypeError('Codex backend must be cli or app');
  return { codex_server_mode: mode };
}

function codexCliBackendStatus(status) {
  if (!status) return { detail: tx('s.utils.codexBackends.3'), ready: false };
  return {
    detail: [status.version, status.path || status.error].filter(Boolean).join(' · ') || status.command || tx('s.utils.codexBackends.3'),
    ready: status.available === true,
  };
}

function codexAppBackendStatus(status) {
  if (!status) return { detail: tx('s.utils.codexBackends.3'), integrationReady: false, ready: false, running: false };
  const integration = status.native_host_configured ? tx('s.utils.codexBackends.4') : tx('s.utils.codexBackends.5');
  const running = status.running ? tx('s.utils.codexBackends.6') : tx('s.utils.codexBackends.7');
  return {
    detail: [status.version, status.path, integration, running].filter(Boolean).join(' · '),
    integrationReady: status.native_host_configured === true,
    ready: status.installed === true,
    running: status.running === true,
  };
}
