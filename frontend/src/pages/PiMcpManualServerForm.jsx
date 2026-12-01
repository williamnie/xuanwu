import { tx } from '../i18n/tx.js';
// 手动添加 MCP server：本机 stdio 进程，或远程 HTTP / SSE 服务。

export function ManualServerForm({ form, saving, setForm, submit }) {
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const remote = form.type !== 'stdio';
  const ready = form.name && (remote ? form.url : form.command);
  return (
    <form className="pi-mcp-panel__section" onSubmit={submit}>
      <h3 className="pi-mcp-panel__section-title">Manual MCP servers</h3>
      <div className="pi-mcp-panel__form-grid">
        <TextField label="Name" onChange={(value) => update('name', value)} placeholder="Fixture MCP" value={form.name} />
        <label className="form-group pi-mcp-panel__field">
          <span className="ds-mono-label">transport</span>
          <select aria-label="MCP transport" className="form-control" onChange={(event) => update('type', event.target.value)} value={form.type}>
            <option value="stdio">{tx('s.PiMcpManualServerForm.1')}</option>
            <option value="http">{tx('s.PiMcpManualServerForm.2')}</option>
            <option value="sse">SSE</option>
          </select>
        </label>
        {remote ? <>
          <TextField label="url" onChange={(value) => update('url', value)} placeholder="https://mcp.example.com/mcp" value={form.url} />
          <TextField label="headers (KEY=value)" onChange={(value) => update('headers', value)} placeholder="Authorization=Bearer xxx" value={form.headers} />
        </> : <>
          <TextField label="stdio command" onChange={(value) => update('command', value)} placeholder="npx" value={form.command} />
          <TextField label="args" onChange={(value) => update('args', value)} placeholder="-y @scope/server" value={form.args} />
          <TextField label="env allowlist (KEY=value)" onChange={(value) => update('envKeys', value)} placeholder="API_TOKEN=sk_xxx, MCP_HOME=/tmp" value={form.envKeys} />
        </>}
      </div>
      <button className="btn btn-primary" disabled={saving || !ready} type="submit">{saving ? 'Saving...' : remote ? 'Add remote server' : 'Add manual stdio server'}</button>
    </form>
  );
}

function TextField({ label, onChange, placeholder, value }) {
  return <label className="form-group pi-mcp-panel__field"><span className="ds-mono-label">{label}</span><input className="form-control" onChange={(event) => onChange(event.target.value)} placeholder={placeholder} value={value} /></label>;
}
