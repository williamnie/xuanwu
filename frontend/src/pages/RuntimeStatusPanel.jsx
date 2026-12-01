import { systemApi } from '../api/system.js';
import { connectorsApi } from '../api/connectors.js';
import { useEffect, useState } from 'react';
import { AlertTriangle, Copy, Download, RefreshCw } from 'lucide-react';
import { message } from '../store/toastStore';
import RuntimeLogsPanel from '../components/RuntimeLogsPanel';
import { PanelLoader } from '../components/TurtleLoader';
import { formatRuntimeLogsSummary } from '../utils/runtimeLogs';
import { buildRuntimeDiagnosticsBundle, formatRuntimeDiagnosticsBundle } from '../utils/runtimeDiagnostics';
import { APP_VERSION, buildVersionSummary } from '../version';
import { tx } from '../i18n/tx.js';

export default function RuntimeStatusPanel() {
  const [status, setStatus] = useState(null);
  const [logs, setLogs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(true);
  const [error, setError] = useState('');
  const [logsError, setLogsError] = useState('');
  const [doctorLoading, setDoctorLoading] = useState(false);

  useEffect(() => {
    loadStatus(setStatus, setError, setLoading);
    loadLogs(setLogs, setLogsError, setLogsLoading);
  }, []);

  const handleCopyDoctor = () => copyDoctor(setDoctorLoading);
  const handleDownloadDiagnostics = () => downloadDiagnostics(setDoctorLoading);
  const handleCopyLogs = () => copyLogs(logs);
  const handleRefresh = () => {
    loadStatus(setStatus, setError, setLoading);
    loadLogs(setLogs, setLogsError, setLogsLoading);
  };

  return (
    <section className="glass-card runtime-status">
      <div className="runtime-status__header">
        <RuntimeHealthLine loading={loading} status={status} />
        <div className="runtime-status__actions">
          <button className="btn btn-secondary" onClick={handleCopyDoctor} disabled={doctorLoading}>
            <Copy size={15} />{tx('s.RuntimeStatusPanel.1')}</button>
          <button className="btn btn-secondary" onClick={handleDownloadDiagnostics} disabled={doctorLoading}>
            <Download size={15} />{tx('s.RuntimeStatusPanel.2')}</button>
          <button className="btn btn-secondary" onClick={handleRefresh} disabled={loading || logsLoading}>
            <RefreshCw size={15} className={(loading || logsLoading) ? 'spin-animation' : ''} />{tx('s.RuntimeStatusPanel.3')}</button>
        </div>
      </div>
      {error && <div className="runtime-status__error">{error}</div>}
      {!error && <RuntimeStatusBody status={status} />}
      <details className="settings-disclosure runtime-status__logs">
        <summary><strong>{tx('s.RuntimeStatusPanel.4')}</strong></summary>
        <div className="settings-disclosure-content">
          <RuntimeLogsPanel logs={logs} loading={logsLoading} error={logsError} onCopy={handleCopyLogs} />
        </div>
      </details>
    </section>
  );
}

function loadStatus(setStatus, setError, setLoading) {
  setLoading(true);
  systemApi.getSystemStatus()
    .then(data => { setStatus(data); setError(''); })
    .catch(err => setError(err.message || tx('s.RuntimeStatusPanel.5')))
    .finally(() => setLoading(false));
}

function loadLogs(setLogs, setError, setLoading) {
  setLoading(true);
  systemApi.getRuntimeLogs(120)
    .then(data => { setLogs(data); setError(''); })
    .catch(err => setError(err.message || tx('s.RuntimeStatusPanel.6')))
    .finally(() => setLoading(false));
}

async function copyDoctor(setDoctorLoading) {
  await withDoctor(setDoctorLoading, async (summary) => {
    await copyText(formatDoctor(summary));
    message.success(tx('s.RuntimeStatusPanel.7'));
  });
}

async function downloadDiagnostics(setDoctorLoading) {
  setDoctorLoading(true);
  try {
    const [doctor, logs, connectors] = await Promise.all([
      systemApi.getRuntimeDoctor(),
      systemApi.getRuntimeLogs(120),
      connectorsApi.getPiConnectorDiagnostics(),
    ]);
    const bundle = buildRuntimeDiagnosticsBundle({ connectors, doctor, logs });
    downloadText(`xuanwu-runtime-diagnostics-${safeTimestamp(bundle.generated_at)}.json`, formatRuntimeDiagnosticsBundle(bundle));
    message.success(tx('s.RuntimeStatusPanel.8'));
  } catch (err) {
    message.error(err.message || tx('s.RuntimeStatusPanel.9'));
  } finally {
    setDoctorLoading(false);
  }
}

async function copyLogs(logs) {
  if (!logs) {
    message.error(tx('s.RuntimeStatusPanel.10'));
    return;
  }
  try {
    await copyText(formatRuntimeLogsSummary(logs));
    message.success(tx('s.RuntimeStatusPanel.11'));
  } catch (err) {
    message.error(err.message || tx('s.RuntimeStatusPanel.12'));
  }
}

async function withDoctor(setDoctorLoading, action) {
  setDoctorLoading(true);
  try {
    await action(await systemApi.getRuntimeDoctor());
  } catch (err) {
    message.error(err.message || tx('s.RuntimeStatusPanel.13'));
  } finally {
    setDoctorLoading(false);
  }
}

function formatDoctor(summary) {
  return JSON.stringify(summary, null, 2);
}

function safeTimestamp(value) {
  return (value || new Date().toISOString()).replace(/[:.]/g, '-');
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
  return Promise.resolve();
}

function downloadText(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// 只保留一行健康摘要；10 项状态卡与进程组内存明细都在诊断包（/api/system/doctor）里，排查时下载即可。
function RuntimeHealthLine({ loading, status }) {
  if (loading && !status) return <PanelLoader label={tx('s.RuntimeStatusPanel.14')} />;
  if (!status) return <div className="runtime-status__empty">{tx('s.RuntimeStatusPanel.15')}</div>;
  const reasons = status.health?.reasons || [];
  const items = [
    ['API', status.service?.alive],
    [tx('s.RuntimeStatusPanel.16'), status.db?.ok],
    [tx('s.RuntimeStatusPanel.17'), !reasons.some(reason => String(reason.code || '').startsWith('provider_'))],
  ];
  return (
    <ul className="runtime-status__health" aria-label={tx('s.RuntimeStatusPanel.18')}>
      {items.map(([label, ok]) => (
        <li key={label}>
          <span className={`status-dot runtime-status__dot ${ok ? 'active' : 'idle'}`}></span>
          {label} <strong>{ok ? tx('s.RuntimeStatusPanel.19') : tx('s.RuntimeStatusPanel.20')}</strong>
        </li>
      ))}
      <li>{tx('s.RuntimeStatusPanel.21')} <strong>{status.runner?.running_issues || 0} {tx('s.RuntimeStatusPanel.22')} {status.runner?.max_parallel_projects || 1}</strong></li>
    </ul>
  );
}

function RuntimeStatusBody({ status }) {
  if (!status) return null;
  const version = buildVersionSummary(APP_VERSION, status);
  const reasons = status.health?.reasons || [];
  return (
    <div className="runtime-status__body">
      {reasons.length ? <ul className="runtime-status__reasons">{reasons.map(reason => <li key={`${reason.code}:${reason.source_ref}`}>{reason.message || reason.code}</li>)}</ul> : null}
      <SecurityWarnings warnings={status.security?.warnings || []} />
      {version.ok ? null : <VersionSummaryCard summary={version} />}
    </div>
  );
}

function SecurityWarnings({ warnings }) {
  if (warnings.length === 0) {
    return null;
  }
  return (
    <div className="runtime-status__warning-card">
      <div className="runtime-status__title-row">
        <AlertTriangle size={16} color="var(--warning)" />{tx('s.RuntimeStatusPanel.23')}</div>
      <ul className="runtime-status__warning-list">
        {warnings.map(warning => (
          <li key={warning.code}>{warning.message || warning.code}</li>
        ))}
      </ul>
    </div>
  );
}

function VersionSummaryCard({ summary }) {
  return (
    <div className={`runtime-status__version ${summary.ok ? 'is-success' : 'is-warning'}`}>
      <div className="runtime-status__title-row">
        {!summary.ok && <AlertTriangle size={16} color="var(--warning)" />}{tx('s.RuntimeStatusPanel.24')}</div>
      <div className="runtime-status__version-summary">
        <span>Frontend: <strong>{summary.frontendVersion}</strong></span>
        <span>Backend: <strong>{summary.backendVersion}</strong></span>
        <span>Build stamp: <strong>{summary.distStampStatus}</strong></span>
      </div>
      {summary.buildStamp && (
        <div className="runtime-status__build-stamp">
          Runtime stamp: {summary.buildStamp}
        </div>
      )}
      <VersionWarnings warnings={summary.warnings} />
    </div>
  );
}

function VersionWarnings({ warnings }) {
  if (warnings.length === 0) {
    return <div className="runtime-status__version-ok">{tx('s.RuntimeStatusPanel.25')}</div>;
  }
  return (
    <ul className="runtime-status__version-warnings">
      {warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>
  );
}
