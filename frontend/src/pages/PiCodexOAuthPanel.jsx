import { codexLoginMessage } from './piCredentialSource.js';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n/context.js';

export function CodexLoginReuse({ state }) {
  const { t } = useI18n();
  const status = state.oauthStatus?.codex_login;
  return (
    <section className="supervisor-oauth-panel">
      <div className="supervisor-oauth-heading">
        <div><strong>{t('credential.reuse')}</strong><p>{t('credential.reuseHint')}</p></div>
      </div>
      <p className="supervisor-oauth-status" role="status">{t('credential.authorization', { status: t(codexLoginMessage(status)) })}</p>
      <div className="supervisor-oauth-controls">
        <button className="btn btn-secondary" disabled={state.oauthBusy} onClick={state.loadOAuthStatus} type="button"><RefreshCw size={14} />{t('credential.refreshStatus')}</button>
        <button className="btn btn-secondary" onClick={state.selectOAuthMode} type="button">{t('credential.switchStored')}</button>
      </div>
      <p className="supervisor-oauth-status">{t('credential.switchHint')}</p>
    </section>
  );
}
