import { useState } from 'react';
import { tx } from '../i18n/tx.js';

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
      <span className="ds-mono-label">{missing.length ? tx('s.PiMcpServerAccess.1') : tx('s.PiMcpServerAccess.2')}</span>
      {required.map((item) => (
        <label className="form-group pi-mcp-panel__field" key={`${item.kind}:${item.name}`}>
          <span className="ds-mono-label">{item.kind} {item.name}</span>
          <input autoComplete="off" className="form-control" onChange={(event) => setValues((current) => ({ ...current, [`${item.kind}:${item.name}`]: event.target.value }))}
            placeholder={stored(item) ? redactedText : item.description || ''} type="password" value={values[`${item.kind}:${item.name}`] || ''} />
        </label>
      ))}
      <div className="pi-mcp-panel__actions">
        <button className="btn btn-secondary" disabled={!Object.values(values).some(Boolean)} onClick={() => { onSave(server, values); setValues({}); }} type="button">{tx('s.PiMcpServerAccess.3')}</button>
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
    return <div className="pi-mcp-panel__actions"><button className="btn btn-secondary" onClick={() => state.signIn(server)} type="button">{tx('s.PiMcpServerAccess.4')}</button></div>;
  }
  return (
    <div className="pi-mcp-panel__capability-group">
      <div className="pi-mcp-panel__muted">
        {signIn?.connected ? tx('s.PiMcpServerAccess.5') : needsAuth ? tx('s.PiMcpServerAccess.6') : tx('s.PiMcpServerAccess.7')}
        {signIn?.last_error ? tx('s.PiMcpServerAccess.8', { last_error: signIn.last_error }) : ''}
      </div>
      <div className="pi-mcp-panel__actions">
        <button className="btn btn-secondary" onClick={() => state.signIn(server)} type="button">{signIn?.connected ? tx('s.PiMcpServerAccess.9') : tx('s.PiMcpServerAccess.10')}</button>
        {signIn?.connected && <button className="btn btn-secondary" onClick={() => state.signOut(server)} type="button">{tx('s.PiMcpServerAccess.11')}</button>}
      </div>
      {signIn?.pending && <>
        <div className="pi-mcp-panel__muted">{tx('s.PiMcpServerAccess.12')}</div>
        <div className="pi-mcp-panel__actions">
          <input aria-label={tx('s.PiMcpServerAccess.13', { value: server.name || server.id })} className="form-control" onChange={(event) => setPasted(event.target.value)} placeholder={signIn.redirect_url ? `${signIn.redirect_url}?code=…` : 'http://…?code=…&state=…'} value={pasted} />
          <button className="btn btn-secondary" disabled={!pasted} onClick={() => { state.completeSignIn(server, pasted); setPasted(''); }} type="button">{tx('s.PiMcpServerAccess.14')}</button>
        </div>
      </>}
    </div>
  );
}
