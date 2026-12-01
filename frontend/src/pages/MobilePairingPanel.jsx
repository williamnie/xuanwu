import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { request } from '../api/base.js';
import { tx } from '../i18n/tx.js';

export default function MobilePairingPanel() {
  const [devices, setDevices] = useState([]);
  const [hub, setHub] = useState(window.location.origin);
  const [name, setName] = useState(tx('s.MobilePairingPanel.1'));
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
      <h2>{tx('s.MobilePairingPanel.2')}</h2>
      <p>{tx('s.MobilePairingPanel.3')}</p>
    </div></div>
    {error && <div className="settings-inline-error" role="alert">{error}</div>}
    <div className="form-group"><label htmlFor="mobile-hub">{tx('s.MobilePairingPanel.4')}</label>
      <input id="mobile-hub" className="form-control" aria-label={tx('s.MobilePairingPanel.4')} value={hub} onChange={event => setHub(event.target.value)} placeholder="https://your-hub.ts.net" />
    </div>
    <div className="form-group"><label htmlFor="mobile-name">{tx('s.MobilePairingPanel.5')}</label>
      <input id="mobile-name" className="form-control" aria-label={tx('s.MobilePairingPanel.5')} value={name} maxLength={80} onChange={event => setName(event.target.value)} />
    </div>
    <button type="button" className="btn btn-secondary" disabled={busy || !name.trim()} onClick={create}>{tx('s.MobilePairingPanel.6')}</button>
    {pairing && <div className="remote-token-reveal">
      <p>{tx('s.MobilePairingPanel.7')}</p>
      <QRCodeSVG value={pairing.pairing_uri} size={192} marginSize={4} fgColor="var(--terminal-bg)" bgColor="var(--terminal-text)" title={tx('s.MobilePairingPanel.8')} />
      <textarea className="form-control" aria-label={tx('s.MobilePairingPanel.9')} readOnly value={pairing.pairing_uri} />
      <button type="button" className="btn btn-secondary" onClick={() => setPairing(null)}>{tx('s.MobilePairingPanel.10')}</button>
    </div>}
    {devices.map(device => <div className="remote-token-summary" key={device.id}>
      <div><strong>{device.name}</strong><p>{device.revoked_at ? tx('s.MobilePairingPanel.11') : tx('s.MobilePairingPanel.12')}</p></div>
      {!device.revoked_at && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => revoke(device.id)}>{tx('s.MobilePairingPanel.13')}</button>}
    </div>)}
  </section>;
}
