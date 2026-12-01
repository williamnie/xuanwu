import { codexLoginMessage, sourceForForm } from './piCredentialSource.js';
import { useI18n } from '../i18n/context.js';
import { piConnectionStatus } from './piConnectionStatus.js';
import { connectionTarget } from './piProviderConnectionLabels.js';
import { GENERIC_OAUTH_API } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';

export function ConnectionProgress({ oauthMode, state }) {
  const { t } = useI18n();
  const reuse = oauthMode && sourceForForm(state.form) === 'codex_login';
  const status = piConnectionStatus(state);
  const modelStatus = {
    untested: tx('s.PiProviderConnectionProgress.1'),
    passed: tx('s.PiProviderConnectionProgress.2'),
    failed: tx('s.PiProviderConnectionProgress.3'),
    testing: tx('s.PiProviderConnectionProgress.4'),
  }[status.model];
  return (
    <aside className="provider-progress-rail">
      <span className="provider-console-label">{tx('s.PiProviderConnectionProgress.5')}</span>
      <div className="provider-progress-list" role="status">
        <ProgressStep index="1" label={tx('s.PiProviderConnectionProgress.6')} ready={status.authorized} value={reuse ? t('credential.authorization', { status: t(codexLoginMessage(state.oauthStatus?.codex_login)) }) : status.authorized ? (tx('s.PiProviderConnectionProgress.7')) : (tx('s.PiProviderConnectionProgress.8'))} />
        <ProgressStep index="2" label={tx('s.PiProviderConnectionProgress.9')} ready={status.model === 'passed'} value={modelStatus} />
      </div>
      <div className="provider-connection-summary">
        <span>{tx('s.PiProviderConnectionProgress.10')}</span>
        <dl>
          <div><dt>{tx('s.PiProviderConnectionProgress.11')}</dt><dd>{reuse ? t('credential.reuse') : state.form.api === GENERIC_OAUTH_API ? `OAuth · ${state.form.modelProvider}` : oauthMode ? 'Codex OAuth' : 'API Key'}</dd></div>
          <div><dt>{tx('s.PiProviderConnectionProgress.12')}</dt><dd>{state.form.api}</dd></div>
          <div><dt>{tx('s.PiProviderConnectionProgress.13')}</dt><dd>{oauthMode ? (tx('s.PiProviderConnectionProgress.14')) : connectionTarget(state.form.baseUrl)}</dd></div>
          <div><dt>{tx('s.PiProviderConnectionProgress.9')}</dt><dd>{state.form.modelId || (tx('s.PiProviderConnectionProgress.15'))}</dd></div>
        </dl>
      </div>
    </aside>
  );
}

function ProgressStep({ index, label, ready, value }) {
  return (
    <div className={`provider-progress-step ${ready ? 'ready' : ''}`}>
      <span>{ready ? '✓' : index}</span>
      <div><strong>{label}</strong><small>{value}</small></div>
    </div>
  );
}
