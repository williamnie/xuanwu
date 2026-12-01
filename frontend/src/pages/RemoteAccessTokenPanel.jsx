import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { setAuthToken } from '../api/authToken.js';
import { systemApi } from '../api/system.js';
import { message } from '../store/toastStore.js';
import { tx } from '../i18n/tx.js';

export default function RemoteAccessTokenPanel() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [revealedToken, setRevealedToken] = useState('');

  useEffect(() => {
    systemApi.getAuthTokenStatus()
      .then(value => { setStatus(value); setError(''); })
      .catch(err => setError(err.message || tx('s.RemoteAccessTokenPanel.1')))
      .finally(() => setLoading(false));
  }, []);

  const rotate = async () => {
    setRotating(true);
    setError('');
    try {
      const result = await systemApi.rotateAuthToken();
      setAuthToken(result.token);
      setRevealedToken(result.token);
      setConfirming(false);
      message.success(tx('s.RemoteAccessTokenPanel.2'));
    } catch (err) {
      setError(err.message || tx('s.RemoteAccessTokenPanel.3'));
    } finally {
      setRotating(false);
    }
  };

  const copy = async () => {
    try {
      await copyText(revealedToken);
      message.success(tx('s.RemoteAccessTokenPanel.4'));
    } catch (err) {
      message.error(err.message || tx('s.RemoteAccessTokenPanel.5'));
    }
  };

  return (
    <>
    <section className="glass-card remote-token-panel">
      <div className="remote-token-header">
        <div>
          <div className="settings-entry-eyebrow">Access security</div>
          <h2><KeyRound size={16} /> Remote access token</h2>
          <p>{tx('s.RemoteAccessTokenPanel.6')}</p>
        </div>
        <TokenStatus status={status} loading={loading} />
      </div>

      {error && <div className="settings-inline-error" role="alert">{error}</div>}

      {revealedToken ? (
        <div className="remote-token-reveal" role="status">
          <div className="remote-token-reveal-heading">
            <div><ShieldCheck size={16} /><strong>{tx('s.RemoteAccessTokenPanel.7')}</strong></div>
            <button className="btn btn-secondary" onClick={copy} type="button"><Copy size={15} />{tx('s.RemoteAccessTokenPanel.8')}</button>
          </div>
          <code>{revealedToken}</code>
          <p>{tx('s.RemoteAccessTokenPanel.9')}</p>
          <button className="btn btn-primary" onClick={() => setRevealedToken('')} type="button"><Check size={15} />{tx('s.RemoteAccessTokenPanel.10')}</button>
        </div>
      ) : confirming ? (
        <div className="remote-token-confirm" role="alert">
          <TriangleAlert size={16} />
          <div>
            <strong>{tx('s.RemoteAccessTokenPanel.11')}</strong>
            <p>{tx('s.RemoteAccessTokenPanel.12')}</p>
            <div className="remote-token-actions">
              <button className="btn btn-secondary" disabled={rotating} onClick={() => setConfirming(false)} type="button">{tx('s.RemoteAccessTokenPanel.13')}</button>
              <button className="btn btn-primary" disabled={rotating} onClick={rotate} type="button">
                <RefreshCw className={rotating ? 'spin-animation' : ''} size={15} />
                {rotating ? tx('s.RemoteAccessTokenPanel.14') : tx('s.RemoteAccessTokenPanel.15')}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="remote-token-summary">
          <div>
            <strong>{status?.source === 'environment' ? tx('s.RemoteAccessTokenPanel.16') : tx('s.RemoteAccessTokenPanel.17')}</strong>
            <p>{status?.source === 'environment'
              ? tx('s.RemoteAccessTokenPanel.18')
              : tx('s.RemoteAccessTokenPanel.19')}</p>
          </div>
          <button className="btn btn-secondary" disabled={loading || !status?.rotatable} onClick={() => setConfirming(true)} type="button">
            <RefreshCw size={15} />{tx('s.RemoteAccessTokenPanel.20')}</button>
        </div>
      )}
    </section>
    </>
  );
}

function TokenStatus({ loading, status }) {
  if (loading) return <span className="remote-token-badge">{tx('s.RemoteAccessTokenPanel.21')}</span>;
  return (
    <span className="remote-token-badge active">
      <ShieldCheck size={14} />{status?.configured ? tx('s.RemoteAccessTokenPanel.22') : tx('s.RemoteAccessTokenPanel.23')}
    </span>
  );
}

function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const textarea = document.createElement('textarea');
  textarea.value = text;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
  return Promise.resolve();
}
