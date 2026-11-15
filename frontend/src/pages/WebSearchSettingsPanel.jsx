import { useEffect, useState } from 'react';
import { webSearchApi } from '../api/webSearch.js';
import { Field } from './PiSettingsFields.jsx';
import './WebSearchSettingsPanel.css';

const fields = data => ({ enabled: data.enabled, provider: data.provider, endpoint: data.endpoint || '' });

export default function WebSearchSettingsPanel() {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState({ enabled: false, provider: 'tavily', endpoint: '' });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    webSearchApi.get().then(data => {
      if (active) { setSaved(data); setDraft(fields(data)); }
    }).catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [reload]);
  const dirty = Boolean(saved && (key || JSON.stringify(draft) !== JSON.stringify(fields(saved))));
  const endpointRequired = ['searxng', 'custom'].includes(draft.provider);
  const update = (name, value) => {
    setDraft(current => ({ ...current, [name]: value })); setStatus(''); setError('');
  };
  const save = async event => {
    event.preventDefault();
    if (busy || !saved || (endpointRequired && !draft.endpoint.trim())) return;
    setBusy(true); setError(''); setStatus('');
    try {
      const data = await webSearchApi.save({ ...draft, api_key: key });
      setSaved(data); setDraft(fields(data)); setKey(''); setStatus('已保存');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const test = async () => {
    if (busy || !saved || dirty) return;
    setBusy(true); setError(''); setStatus('');
    try {
      const data = await webSearchApi.test();
      setStatus(`搜索成功：${data.count} 条`);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return (
    <section className="web-search-settings" aria-labelledby="web-search-title">
      <h2 id="web-search-title">联网搜索</h2>
      <p>测试使用已保存的配置。修改后请先保存，再启用测试。</p>
      <form onSubmit={save}>
        <div className="web-search-settings__fields">
          <Field label="搜索服务">
            <select className="form-control" value={draft.provider} disabled={busy || !saved} onChange={event => update('provider', event.target.value)}>
              <option value="tavily">Tavily</option><option value="brave">Brave</option>
              <option value="searxng">SearXNG</option><option value="custom">自定义</option>
            </select>
          </Field>
          <Field label="地址" hint={endpointRequired ? '必填' : '可选，留空使用默认地址'}>
            <input className="form-control" type="url" required={endpointRequired} value={draft.endpoint} disabled={busy || !saved} onChange={event => update('endpoint', event.target.value)} />
          </Field>
          <Field label="API Key" hint={saved?.api_key_configured ? '已配置，留空不改' : '留空不改'}>
            <input className="form-control" type="password" autoComplete="new-password" value={key} disabled={busy || !saved} onChange={event => { setKey(event.target.value); setStatus(''); setError(''); }} />
          </Field>
          <label className="web-search-settings__toggle">
            <input type="checkbox" role="switch" checked={draft.enabled} disabled={busy || !saved} onChange={event => update('enabled', event.target.checked)} />
            <span className="ds-mono-label">启用联网搜索</span>
          </label>
        </div>
        <div className="web-search-settings__actions">
          <button className="btn btn-secondary" type="submit" disabled={busy || !saved || (endpointRequired && !draft.endpoint.trim())}>保存</button>
          <button className="btn btn-secondary" type="button" disabled={busy || !saved || dirty || !saved.enabled} onClick={test}>测试</button>
          {!saved && !busy && <button className="btn btn-secondary" type="button" onClick={() => { setBusy(true); setError(''); setReload(value => value + 1); }}>重试</button>}
        </div>
      </form>
      {busy && <p role="status">处理中…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p className="web-search-settings__error" role="alert">{error}</p>}
    </section>
  );
}
