
import { AlertTriangle, ArrowLeft, Clock3, LoaderCircle, RefreshCw } from 'lucide-react';

import { RUN_EVENT_SCAN_LIMIT } from './runDetailModel.js';
import { tx } from '../../i18n/tx.js';

export function Metric({ label, value, detail }) {
  return <div><span>{label}</span><strong title={value}>{value}</strong>{detail ? <small className="run-cost-completeness">{detail}</small> : null}</div>;
}

export function ResourceHeader({ eyebrow, icon: Icon, loading, onRefresh, title }) {
  return (
    <header className="run-resource-header">
      <div><span>{eyebrow}</span><h2><Icon size={14} /> {title}</h2></div>
      <button aria-label={tx('s.runs.RunDetailPrimitives.1', { title })} disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw className={loading ? 'is-spinning' : ''} size={14} /> {tx('s.runs.RunDetailPrimitives.2')}</button>
    </header>
  );
}

export function EventPageFooter({ events }) {
  return (
    <footer className="run-event-page-footer">
      {events.scanned >= RUN_EVENT_SCAN_LIMIT ? <span>{tx('s.runs.RunDetailPrimitives.3')}</span> : null}
      {events.hasOlder ? (
        <button disabled={events.loadingMore} onClick={events.loadMore} type="button">
          {events.loadingMore ? <LoaderCircle className="is-spinning" size={13} /> : <Clock3 size={13} />}
          {events.loadingMore ? tx('s.runs.RunDetailPrimitives.4') : tx('s.runs.RunDetailPrimitives.5')}
        </button>
      ) : null}
    </footer>
  );
}

export function EmptyState({ icon: Icon, text }) {
  return <div className="run-detail-empty"><Icon size={16} /><span>{text}</span></div>;
}

export function ErrorState({ error, onRetry }) {
  return <div className="run-detail-error" role="alert"><span>{error}</span><button onClick={onRetry} type="button">{tx('s.runs.RunDetailPrimitives.6')}</button></div>;
}

export function NewProviderSessionNotice({ onBack }) {
  return (
    <div className="run-surface-notice">
      <button className="btn btn-secondary" onClick={onBack} type="button"><ArrowLeft size={14} />{tx('s.runs.RunDetailPrimitives.7')}</button>
      <strong>{tx('s.runs.RunDetailPrimitives.8')}</strong>
    </div>
  );
}

export function RunLoadError({ error, onBack, onRetry }) {
  return (
    <div className="run-load-error" role="alert">
      <AlertTriangle size={16} />
      <strong>{tx('s.runs.RunDetailPrimitives.9')}</strong>
      <span>{error}</span>
      <button onClick={onRetry} type="button">{tx('s.runs.RunDetailPrimitives.6')}</button>
      <button onClick={onBack} type="button">{tx('s.runs.RunDetailPrimitives.10')}</button>
    </div>
  );
}
