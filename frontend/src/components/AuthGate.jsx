import { useState } from 'react';
import { Eye, EyeOff, KeyRound, Terminal } from 'lucide-react';
import { setAuthToken } from '../api/authToken';
import { BRAND } from '../brand';
import BrandMark from './BrandMark';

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
      setError(err?.message || 'Token 校验失败');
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
            <div className="auth-eyebrow"><KeyRound size={13} /> 首次连接</div>
            <h1 className="auth-title">连接 {BRAND.hanzi} {BRAND.name}</h1>
            <p className="auth-copy">第一次打开需要确认是你本人。登录一次后，这个浏览器会一直记住。</p>
          </div>
        </div>
        <div className="auth-token-guide">
          <div className="auth-token-guide-title"><Terminal size={15} /> 最快的方式</div>
          <p>在装了玄武的电脑上打开终端，运行下面这句，浏览器会自动打开并登录：</p>
          <div className="auth-token-platforms">
            <div className="auth-token-platform">
              <code>xuanwu open</code>
            </div>
          </div>
          <p className="auth-token-guide-note">在另一台电脑上访问时，用 <code>xuanwu open --print</code> 打印登录链接，复制过来打开；或者把下面查到的 token 粘贴进来。</p>
          <details>
            <summary>手动查看 token</summary>
            <div className="auth-token-platforms">
              <div className="auth-token-platform">
                <strong>Release 安装器（macOS / Linux）</strong>
                <code>cat "$HOME/.local/state/xuanwu/auth_token"</code>
              </div>
              <div className="auth-token-platform">
                <strong>macOS · 源码部署（./deploy.sh）</strong>
                <code>cat "$HOME/Library/Application Support/xuanwu-bun-live/state/auth_token"</code>
              </div>
            </div>
            <p className="auth-token-guide-note">如果设置了 <code>XUANWU_AUTH_TOKEN_FILE</code> 或 <code>XUANWU_STATE_DIR</code>，以部署终端打印的实际路径为准。</p>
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
              aria-label={visible ? '隐藏 token' : '显示 token'}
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
          {submitting ? '正在验证…' : '验证并进入'}
        </button>
      </form>
    </div>
  );
}
