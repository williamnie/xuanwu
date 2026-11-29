import { useState } from 'react';

// MCP server 的访问凭据：玄武安装时列出的密钥、远程 server 的 OAuth 登录。

const redactedText = '[redacted]';

/** 玄武安装时列出的密钥：用户在这里填，玄武看不到。已存的值显示为 [redacted]，留空或不改就保留原值。 */
export function SecretsForm({ onSave, server }) {
  const required = Array.isArray(server.metadata?.setup_fields) ? server.metadata.setup_fields : [];
  const [values, setValues] = useState({});
  if (!required.length) return null;
  const stored = (item) => (item.kind === 'header' ? server.headers : server.env)?.[item.name];
  const missing = required.filter((item) => !stored(item));
  return (
    <div className="pi-mcp-panel__capability-group">
      <span className="ds-mono-label">{missing.length ? '需要填写的密钥' : '密钥（已保存）'}</span>
      {required.map((item) => (
        <label className="form-group pi-mcp-panel__field" key={`${item.kind}:${item.name}`}>
          <span className="ds-mono-label">{item.kind} {item.name}</span>
          <input autoComplete="off" className="form-control" onChange={(event) => setValues((current) => ({ ...current, [`${item.kind}:${item.name}`]: event.target.value }))}
            placeholder={stored(item) ? redactedText : item.description || ''} type="password" value={values[`${item.kind}:${item.name}`] || ''} />
        </label>
      ))}
      <div className="pi-mcp-panel__actions">
        <button className="btn btn-secondary" disabled={!Object.values(values).some(Boolean)} onClick={() => { onSave(server, values); setValues({}); }} type="button">保存密钥</button>
      </div>
    </div>
  );
}

export function RemoteSignIn({ server, state }) {
  const [pasted, setPasted] = useState('');
  if (server.transport_type === 'stdio') return null;
  const signIn = server.sign_in;
  const needsAuth = server.readiness === 'auth_required';
  if (!signIn && !needsAuth) {
    return <div className="pi-mcp-panel__actions"><button className="btn btn-secondary" onClick={() => state.signIn(server)} type="button">授权登录（OAuth）</button></div>;
  }
  return (
    <div className="pi-mcp-panel__capability-group">
      <div className="pi-mcp-panel__muted">
        {signIn?.connected ? 'OAuth 已连接，令牌到期会自动刷新。' : needsAuth ? '这个 server 需要登录授权。' : 'OAuth 未完成。'}
        {signIn?.last_error ? ` 上次错误：${signIn.last_error}` : ''}
      </div>
      <div className="pi-mcp-panel__actions">
        <button className="btn btn-secondary" onClick={() => state.signIn(server)} type="button">{signIn?.connected ? '重新授权' : '授权登录'}</button>
        {signIn?.connected && <button className="btn btn-secondary" onClick={() => state.signOut(server)} type="button">断开授权</button>}
      </div>
      {signIn?.pending && <>
        <div className="pi-mcp-panel__muted">授权后如果浏览器停在打不开的页面，把地址栏里的完整地址粘贴到这里。</div>
        <div className="pi-mcp-panel__actions">
          <input aria-label={`${server.name || server.id} 授权跳转地址`} className="form-control" onChange={(event) => setPasted(event.target.value)} placeholder={signIn.redirect_url ? `${signIn.redirect_url}?code=…` : 'http://…?code=…&state=…'} value={pasted} />
          <button className="btn btn-secondary" disabled={!pasted} onClick={() => { state.completeSignIn(server, pasted); setPasted(''); }} type="button">完成授权</button>
        </div>
      </>}
    </div>
  );
}
