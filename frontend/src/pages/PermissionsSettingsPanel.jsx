import { connectorsApi } from '../api/connectors.js';
import { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { PanelLoader } from '../components/TurtleLoader';
import { connectorPermissionRows } from './settingsProductModels.js';
import { tx } from '../i18n/tx.js';

const RISK_MATRIX = [
  { family: tx('s.PermissionsSettingsPanel.1'), gate: tx('s.PermissionsSettingsPanel.2'), risk: 'read_only', scope: tx('s.PermissionsSettingsPanel.3') },
  { family: tx('s.PermissionsSettingsPanel.4'), gate: tx('s.PermissionsSettingsPanel.5'), risk: 'internal_write', scope: tx('s.PermissionsSettingsPanel.6') },
  { family: tx('s.PermissionsSettingsPanel.7'), gate: tx('s.PermissionsSettingsPanel.5'), risk: 'internal_write', scope: tx('s.PermissionsSettingsPanel.6') },
  { family: tx('s.PermissionsSettingsPanel.8'), gate: tx('s.PermissionsSettingsPanel.5'), risk: 'external_write', scope: tx('s.PermissionsSettingsPanel.9') },
  { family: tx('s.PermissionsSettingsPanel.10'), gate: tx('s.PermissionsSettingsPanel.11'), risk: 'dangerous', scope: tx('s.PermissionsSettingsPanel.12') },
];

export default function PermissionsSettingsPanel({ navigateTo }) {
  const [state, setState] = useState({ connectors: [], error: '', loading: true });
  const load = () => loadPermissions(setState);
  useEffect(() => { load(); }, []);
  const rows = connectorPermissionRows(state.connectors);
  return (
    <section className="glass-card settings-permissions-panel">
      <PanelHeader loading={state.loading} onRefresh={load} />
      {state.error && <div className="settings-inline-error" role="alert">{state.error}</div>}
      {!state.error && state.loading && rows.length === 0 && <PanelLoader label={tx('s.PermissionsSettingsPanel.13')} />}
      {!state.error && (!state.loading || rows.length > 0) && <ConnectorPermissionMatrix rows={rows} />}
      <ApprovalRiskMatrix />
      <AuditBoundary navigateTo={navigateTo} />
    </section>
  );
}

function PanelHeader({ loading, onRefresh }) {
  return (
    <div className="settings-product-header">
      <div>
        <h2><ShieldCheck size={16} color="var(--primary)" /> {tx('s.PermissionsSettingsPanel.14')}</h2>
        <p>{tx('s.PermissionsSettingsPanel.15')}</p>
      </div>
      <button className="btn btn-secondary" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw size={15} className={loading ? 'spin-animation' : ''} />{tx('s.PermissionsSettingsPanel.16')}</button>
    </div>
  );
}

function ConnectorPermissionMatrix({ rows }) {
  return (
    <div className="settings-matrix-block">
      <div className="settings-block-title">{tx('s.PermissionsSettingsPanel.17')}</div>
      {rows.length === 0 ? <div className="settings-empty-state">{tx('s.PermissionsSettingsPanel.18')}</div> : (
        <div className="settings-permission-table settings-connector-permissions" role="table" aria-label={tx('s.PermissionsSettingsPanel.19')}>
          <MatrixHeader labels={[tx('s.PermissionsSettingsPanel.20'), tx('s.PermissionsSettingsPanel.21'), tx('s.PermissionsSettingsPanel.22')]} />
          {rows.map(row => (
            <div className="settings-permission-row" role="row" key={`${row.connectorID}:${row.capabilityID}`} title={row.capabilityID}>
              <span>{row.connectorLabel}</span>
              <span>{row.direction}</span>
              <strong className={row.authorization === 'required' ? 'is-warning' : ''}>{row.authorization}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ApprovalRiskMatrix() {
  return (
    <div className="settings-matrix-block">
      <div className="settings-block-title">{tx('s.PermissionsSettingsPanel.23')}</div>
      <div className="settings-risk-copy"><AlertTriangle size={15} /> {tx('s.PermissionsSettingsPanel.24')}</div>
      <div className="settings-permission-table settings-risk-table" role="table" aria-label={tx('s.PermissionsSettingsPanel.25')}>
        <MatrixHeader labels={[tx('s.PermissionsSettingsPanel.26'), tx('s.PermissionsSettingsPanel.27'), tx('s.PermissionsSettingsPanel.28'), tx('s.PermissionsSettingsPanel.29')]} />
        {RISK_MATRIX.map(row => (
          <div className="settings-permission-row" role="row" key={row.family}>
            <span>{row.family}</span>
            <code>{row.risk}</code>
            <strong className={row.gate === tx('s.PermissionsSettingsPanel.11') ? 'is-danger' : row.gate === tx('s.PermissionsSettingsPanel.5') ? 'is-warning' : ''}>{row.gate}</strong>
            <span>{row.scope}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function MatrixHeader({ labels }) {
  return <div className="settings-permission-row settings-permission-header" role="row">{labels.map(label => <span key={label}>{label}</span>)}</div>;
}

function AuditBoundary({ navigateTo }) {
  return (
    <div className="settings-authority-note">
      <div>
        <strong>{tx('s.PermissionsSettingsPanel.30')}</strong>
        <p>{tx('s.PermissionsSettingsPanel.31')}</p>
      </div>
      <div className="settings-authority-actions">
        <button className="btn btn-secondary" onClick={() => navigateTo?.('inbox')} type="button">{tx('s.PermissionsSettingsPanel.32')}</button>
        <button className="btn btn-secondary" onClick={() => navigateTo?.('pi-activity')} type="button">{tx('s.PermissionsSettingsPanel.33')}</button>
        <button className="btn btn-secondary" onClick={() => navigateTo?.('settings', null, '', '', { settingsSection: 'advanced:autonomy' })} type="button">{tx('s.PermissionsSettingsPanel.34')}</button>
      </div>
    </div>
  );
}

function loadPermissions(setState) {
  setState(previous => ({ ...previous, loading: true }));
  connectorsApi.getPiConnectors()
    .then(data => setState({ connectors: data?.connectors || [], error: '', loading: false }))
    .catch(error => setState(previous => ({ ...previous, error: error.message || tx('s.PermissionsSettingsPanel.35'), loading: false })));
}
