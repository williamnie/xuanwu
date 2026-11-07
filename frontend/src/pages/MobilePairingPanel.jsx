import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { request } from '../api/base.js';

export default function MobilePairingPanel() {
  const [devices, setDevices] = useState([]);
  const [hub, setHub] = useState(window.location.origin);
  const [name, setName] = useState('我的手机');
  const [pairing, setPairing] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = () => request('/api/auth/devices').then(result => setDevices(result.devices));
  useEffect(() => { reload().catch(err => setError(err.message)); }, []);
  const create = async () => {
    setBusy(true); setError('');
    try {
      const result = await request('/api/auth/devices', { method: 'POST', body: JSON.stringify({ hub, name }) });
      setPairing(result); await reload();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const revoke = async id => {
    setBusy(true); setError('');
    try {
      await request(`/api/auth/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (pairing?.device.id === id) setPairing(null);
      await reload();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <section className="glass-card remote-token-panel">
    <div className="remote-token-header"><div>
      <div className="settings-entry-eyebrow">Mobile pairing</div>
      <h2>连接玄武手机 App</h2>
      <p>推荐使用 Tailscale HTTPS 地址。每台手机使用独立令牌，可随时断开。</p>
    </div></div>
    {error && <div className="settings-inline-error" role="alert">{error}</div>}
    <div className="form-group"><label htmlFor="mobile-hub">手机可访问的 hub 地址</label>
      <input id="mobile-hub" className="form-control" aria-label="手机可访问的 hub 地址" value={hub} onChange={event => setHub(event.target.value)} placeholder="https://your-hub.ts.net" />
    </div>
    <div className="form-group"><label htmlFor="mobile-name">手机名称</label>
      <input id="mobile-name" className="form-control" aria-label="手机名称" value={name} maxLength={80} onChange={event => setName(event.target.value)} />
    </div>
    <button type="button" className="btn btn-secondary" disabled={busy || !name.trim()} onClick={create}>生成配对码</button>
    {pairing && <div className="remote-token-reveal">
      <p>用手机 App 扫描；此配对码只显示一次。</p>
      <QRCodeSVG value={pairing.pairing_uri} size={192} marginSize={4} fgColor="var(--terminal-bg)" bgColor="var(--terminal-text)" title="玄武手机配对二维码" />
      <textarea className="form-control" aria-label="配对串" readOnly value={pairing.pairing_uri} />
      <button type="button" className="btn btn-secondary" onClick={() => setPairing(null)}>完成配对</button>
    </div>}
    {devices.map(device => <div className="remote-token-summary" key={device.id}>
      <div><strong>{device.name}</strong><p>{device.revoked_at ? '已断开' : '已授权'}</p></div>
      {!device.revoked_at && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => revoke(device.id)}>断开设备</button>}
    </div>)}
  </section>;
}
