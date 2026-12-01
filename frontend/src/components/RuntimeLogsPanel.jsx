import { Copy, FileText } from 'lucide-react';
import { runtimeLogStats } from '../utils/runtimeLogs';
import './RuntimeLogsPanel.css';
import { tx } from '../i18n/tx.js';

export default function RuntimeLogsPanel({ logs, loading, error, onCopy }) {
  const stats = runtimeLogStats(logs);
  return (
    <div className="runtime-logs-panel">
      <div className="runtime-logs-panel__header">
        <div>
          <div className="runtime-logs-panel__title">
            <FileText size={16} color="var(--primary)" />
            Runtime Logs
          </div>
          <div className="runtime-logs-panel__summary">{tx('s.components.RuntimeLogsPanel.1')} {logs?.line_limit || 120} {tx('s.components.RuntimeLogsPanel.2')} {stats.errors} · warnings {stats.warnings} · missing {stats.missing}
          </div>
        </div>
        <button className="btn btn-secondary" onClick={onCopy} disabled={!logs || loading}>
          <Copy size={15} />{tx('s.components.RuntimeLogsPanel.3')}</button>
      </div>
      {loading && !logs && <div className="runtime-logs-panel__empty">{tx('s.components.RuntimeLogsPanel.4')}</div>}
      {error && <div className="runtime-logs-panel__error">{error}</div>}
      {!error && logs && <RuntimeLogsBody logs={logs} />}
    </div>
  );
}

function RuntimeLogsBody({ logs }) {
  return (
    <div className="runtime-logs-panel__body">
      <ImportantLogLines title={tx('s.components.RuntimeLogsPanel.5')} lines={logs.recent_errors || []} empty={tx('s.components.RuntimeLogsPanel.6')} tone="error" />
      <ImportantLogLines title={tx('s.components.RuntimeLogsPanel.7')} lines={logs.recent_warnings || []} empty={tx('s.components.RuntimeLogsPanel.8')} tone="warning" />
      <LogPathList logs={logs.logs || []} />
    </div>
  );
}

function ImportantLogLines({ title, lines, empty, tone }) {
  return (
    <div>
      <div className="runtime-logs-panel__section-title">{title}</div>
      {lines.length === 0 ? (
        <div className="runtime-logs-panel__section-empty">{empty}</div>
      ) : (
        <div className="runtime-logs-panel__lines">
          {lines.slice(0, 5).map((line, index) => <LogLine key={`${line.source}-${line.time}-${index}`} line={line} tone={tone} />)}
        </div>
      )}
    </div>
  );
}

function LogLine({ line, tone }) {
  return (
    <div className={`runtime-logs-panel__line is-${tone}`}>
      <div className="runtime-logs-panel__line-meta">
        {line.source || 'runtime'} · {line.time || 'time unknown'} · {line.level || 'info'}
      </div>
      <code className="runtime-logs-panel__line-text">
        {line.text}
      </code>
    </div>
  );
}

function LogPathList({ logs }) {
  if (logs.length === 0) {
    return <div className="runtime-logs-panel__section-empty">{tx('s.components.RuntimeLogsPanel.9')}</div>;
  }
  return (
    <div>
      <div className="runtime-logs-panel__section-title">{tx('s.components.RuntimeLogsPanel.10')}</div>
      <div className="runtime-logs-panel__lines">
        {logs.map(log => (
          <div className={`runtime-logs-panel__path${log.available ? '' : ' is-unavailable'}`} key={`${log.source}-${log.path}`}>
            <span className={`status-dot runtime-logs-panel__path-dot ${log.available ? 'active' : 'idle'}`}></span>
            <span className="runtime-logs-panel__path-copy">
              <strong>{log.source || 'runtime'}:</strong> {log.path || 'unknown'}
              {!log.available && <span> · {log.error || tx('s.components.RuntimeLogsPanel.11')}</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
