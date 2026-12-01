import { useState } from 'react';
import { Eye, EyeOff, KeyRound, Terminal } from 'lucide-react';
import { setAuthToken } from '../api/authToken';
import { BRAND } from '../brand';
import BrandMark from './BrandMark';
import { tx } from '../i18n/tx.js';

export default function AuthGate({ onUnlock }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [visible, setVisible] = useState(false);

  const submitToken = async (event) => {
    event.preventDefault();
    const value = token.trim();
    if (!value) return;
    setSubmitting(true);
    setError('');
    try {
      setAuthToken(value);
      await onUnlock();
    } catch (err) {
      setAuthToken('');
      setError(err?.message || tx('s.components.AuthGate.1'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-gate">
      <form className="glass-card auth-card" onSubmit={submitToken}>
        <div className="auth-brand-panel">
          <BrandMark className="auth-brand" />
          <div>
            <div className="auth-eyebrow"><KeyRound size={13} /> {tx('s.components.AuthGate.2')}</div>
            <h1 className="auth-title">{tx('s.components.AuthGate.3')} {BRAND.hanzi} {BRAND.name}</h1>
            <p className="auth-copy">{tx('s.components.AuthGate.4')}</p>
          </div>
        </div>
        <div className="auth-token-guide">
          <div className="auth-token-guide-title"><Terminal size={15} /> {tx('s.components.AuthGate.5')}</div>
          <p>{tx('s.components.AuthGate.6')}</p>
          <div className="auth-token-platforms">
            <div className="auth-token-platform">
              <code>xuanwu open</code>
            </div>
          </div>
          <p className="auth-token-guide-note">{tx('s.components.AuthGate.7')} <code>xuanwu open --print</code> {tx('s.components.AuthGate.8')}</p>
          <details>
            <summary>{tx('s.components.AuthGate.9')}</summary>
            <div className="auth-token-platforms">
              <div className="auth-token-platform">
                <strong>{tx('s.components.AuthGate.10')}</strong>
                <code>cat "$HOME/.local/state/xuanwu/auth_token"</code>
              </div>
              <div className="auth-token-platform">
                <strong>{tx('s.components.AuthGate.11')}</strong>
                <code>cat "$HOME/Library/Application Support/xuanwu-bun-live/state/auth_token"</code>
              </div>
            </div>
            <p className="auth-token-guide-note">{tx('s.components.AuthGate.12')} <code>XUANWU_AUTH_TOKEN_FILE</code> {tx('s.components.AuthGate.13')} <code>XUANWU_STATE_DIR</code>{tx('s.components.AuthGate.14')}</p>
          </details>
        </div>
        <div className="form-group auth-token-form-group">
          <label htmlFor="runner-auth-token"><span className="ds-mono-label">Token</span></label>
          <div className="auth-token-input-wrap">
            <input
              id="runner-auth-token"
              className="form-control"
              type={visible ? 'text' : 'password'}
              autoComplete="current-password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoFocus
            />
            <button
              aria-label={visible ? tx('s.components.AuthGate.15') : tx('s.components.AuthGate.16')}
              className="auth-token-visibility"
              onClick={() => setVisible(value => !value)}
              type="button"
            >
              {visible ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </div>
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={!token.trim() || submitting}>
          {submitting ? tx('s.components.AuthGate.17') : tx('s.components.AuthGate.18')}
        </button>
      </form>
    </div>
  );
}
