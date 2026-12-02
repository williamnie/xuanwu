import { useCallback, useEffect, useState } from 'react';
import { desktopNoticesApi } from '../api/desktopNotices.js';
import { PanelLoader } from '../components/TurtleLoader';
import { message } from '../store/toastStore';
import { tx } from '../i18n/tx.js';

const REASONS = {
  offline: tx('s.DesktopNoticesPanel.1'),
  outdated: tx('s.DesktopNoticesPanel.2'),
  no_desktop: tx('s.DesktopNoticesPanel.3'),
  no_tool: tx('s.DesktopNoticesPanel.4'),
  platform: tx('s.DesktopNoticesPanel.5'),
  no_app: tx('s.DesktopNoticesPanel.17'),
  denied: tx('s.DesktopNoticesPanel.18'),
};

export default function DesktopNoticesPanel() {
  const [targets, setTargets] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try { setTargets((await desktopNoticesApi.list()).targets || []); setError(''); }
    catch (loadError) { setError(loadError?.message || tx('s.DesktopNoticesPanel.6')); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (target, call, failed) => {
    setBusy(target.id);
    try { await call(); setError(''); }
    catch (actError) { setError(actError?.message || failed); }
    finally { setBusy(''); }
  };
  return <DesktopNoticesView
    busy={busy}
    error={error}
    onTest={target => act(target, async () => { await desktopNoticesApi.test(target.id); message.success(tx('s.DesktopNoticesPanel.7', { name: target.name })); }, tx('s.DesktopNoticesPanel.8'))}
    onToggle={(target, enabled) => act(target, async () => setTargets((await desktopNoticesApi.setEnabled(target.id, enabled)).targets || []), tx('s.DesktopNoticesPanel.9'))}
    targets={targets}
  />;
}

export function DesktopNoticesView({ busy = '', error = '', onTest, onToggle, targets }) {
  return (
    <section className="glass-card settings-notification-panel">
      <div className="settings-product-header">
        <div><h3>{tx('s.DesktopNoticesPanel.10')}</h3><p>{tx('s.DesktopNoticesPanel.11')}</p></div>
      </div>
      {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}
      {!targets && !error ? <PanelLoader label={tx('s.DesktopNoticesPanel.12')} /> : null}
      {(targets || []).map(target => (
        <div className="settings-preference-row" key={target.id}>
          <div>
            <strong>{target.name}</strong>
            <span>{[target.id === 'local' ? tx('s.DesktopNoticesPanel.13') : '', target.supported ? '' : REASONS[target.reason] || REASONS.offline].filter(Boolean).join(' · ') || tx('s.DesktopNoticesPanel.14')}</span>
          </div>
          <div className="settings-desktop-notice-actions">
            {target.supported ? <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onTest(target)} type="button">{tx('s.DesktopNoticesPanel.15')}</button> : null}
            <label>
              <input checked={target.enabled} disabled={Boolean(busy) || (!target.supported && !target.enabled)} onChange={event => onToggle(target, event.target.checked)} type="checkbox" />
              {tx('s.DesktopNoticesPanel.16')}
            </label>
          </div>
        </div>
      ))}
    </section>
  );
}
