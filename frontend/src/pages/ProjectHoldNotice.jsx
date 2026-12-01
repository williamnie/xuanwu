import { AlertCircle, RefreshCw } from 'lucide-react';
import { holdReasonLabel, splitHoldText } from './projectHold';
import './ProjectHoldNotice.css';
import { tx } from '../i18n/tx.js';

function HoldText({ label, text }) {
  if (!text) return null;
  const { summary, full, collapsed } = splitHoldText(text);
  if (!collapsed) {
    return <div className="project-hold-notice__text">{label}{summary}</div>;
  }
  return (
    <details className="project-hold-notice__text">
      <summary className="project-hold-notice__summary">{label}{summary}</summary>
      <pre className="project-hold-notice__full-text">
        {full}
      </pre>
    </details>
  );
}

export default function ProjectHoldNotice({ hold, onResume, resuming }) {
  if (!hold) return null;
  return (
    <div className="project-hold-notice">
      <div className="project-hold-notice__header">
        <strong className="project-hold-notice__title">
          <AlertCircle size={13} /> Queue hold · {holdReasonLabel(hold.reason)}
        </strong>
        <button className="btn btn-secondary project-hold-notice__resume" onClick={onResume} disabled={resuming}>
          <RefreshCw size={13} className={resuming ? 'animate-spin' : ''} />
          {resuming ? tx('s.ProjectHoldNotice.1') : tx('s.ProjectHoldNotice.2')}
        </button>
      </div>
      <HoldText text={hold.message} />
      {hold.hold_since && <div className="project-hold-notice__meta project-hold-notice__meta--spaced">{tx('s.ProjectHoldNotice.3')}{hold.hold_since}</div>}
      {hold.next_check_at && <div className="project-hold-notice__meta">{tx('s.ProjectHoldNotice.4')}{hold.next_check_at}</div>}
      <HoldText label={tx('s.ProjectHoldNotice.5')} text={hold.last_check_error} />
      <div className="project-hold-notice__help">{tx('s.ProjectHoldNotice.6')}</div>
    </div>
  );
}
