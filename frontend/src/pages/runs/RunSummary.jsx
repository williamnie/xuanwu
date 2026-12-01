import { displayAgentText } from '../../utils/agentOutcome.js';
import { RunAdvanced } from './RunEventPanels.jsx';
import { Metric, EmptyState } from './RunDetailPrimitives.jsx';
import { durationText, formatTime } from './runDetailFormat.js';
import { useState } from 'react';
import { History } from 'lucide-react';
import EvidencePanel from '../../components/EvidencePanel.jsx';

import { runPhaseLabel } from './runPhaseLabels.js';

import { runStatusLabel } from './runPageModel.js';
import { runCostView } from './runDetailModel.js';
import { tx } from '../../i18n/tx.js';

export default function RunSummary({ attempt, issueId, run }) {
  const progress = run.progress || {};
  const attemptTimeline = (progress.timeline || []).filter(item => !attempt?.id || item.attempt_id === attempt.id);
  const phaseSummary = (progress.phase_summary || []).filter(item => !attempt?.id || item.attempt_id === attempt.id);
  const runCost = runCostView(run.cost);

  return (
    <div className="run-summary-layout">
      <section className="run-summary-main">
        <header className="run-section-heading">
          <div><h2>{tx('s.runs.RunSummary.1')}</h2><span>{tx('s.runs.RunSummary.2')}</span></div>
        </header>
        <div className="run-summary-metrics">
          <Metric label={tx('s.runs.RunSummary.3')} value={runStatusLabel(run.status)} />
          <Metric label={tx('s.runs.RunSummary.4')} value={runPhaseLabel(progress.provider_phase || progress.phase)} />
          <Metric label={tx('s.runs.RunSummary.5')} value={displayAgentText(progress.latest?.summary || run.terminal?.reason) || tx('s.runs.RunSummary.6')} />
          <Metric label={tx('s.runs.RunSummary.7')} value={durationText(run.started_at, run.ended_at)} />
          <Metric label={tx('s.runs.RunSummary.8')} value={runCost.total} detail={runCost.completenessLabel} />
          <Metric label={tx('s.runs.RunSummary.9')} value={runCost.money} />
        </div>
        <section className="run-progress-timeline">
          <div className="run-subsection-title">
            <div><History size={15} /><strong>{tx('s.runs.RunSummary.10')}</strong></div>
            {progress.replay?.timeline_truncated || progress.replay?.source_event_truncated ? <span>{tx('s.runs.RunSummary.11')}</span> : null}
          </div>
          {attemptTimeline.length ? attemptTimeline.map(item => (
            <article data-phase={item.phase} key={`${item.attempt_id}:${item.source_event_id}`}>
              <span className="run-timeline-marker" />
              <div>
                <div><strong>{runPhaseLabel(item.phase)}</strong><time>{formatTime(item.occurred_at)}</time></div>
                {item.summary ? <p>{displayAgentText(item.summary)}</p> : null}
              </div>
            </article>
          )) : phaseSummary.length ? phaseSummary.map(item => (
            <article data-phase={item.phase} key={`${item.attempt_id}:${item.phase}`}>
              <span className="run-timeline-marker" />
              <div><div><strong>{runPhaseLabel(item.phase)}</strong><time>{formatTime(item.last_occurred_at)}</time></div></div>
            </article>
          )) : <EmptyState icon={History} text={tx('s.runs.RunSummary.12')} />}
        </section>
      </section>
      <RunDisclosure title={tx('s.runs.RunSummary.13')}>
        <EvidencePanel runId={run.id} title={tx('s.runs.RunSummary.13')} />
      </RunDisclosure>
      <RunDisclosure title={tx('s.runs.RunSummary.14')}>
        <RunAdvanced attempt={attempt} issueId={issueId} run={run} />
      </RunDisclosure>
    </div>
  );
}

// 仅展开时挂载子组件；原生 details 隐藏内容本身不会停止请求。
function RunDisclosure({ children, title }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="run-summary-disclosure" onToggle={event => setOpen(event.currentTarget.open)} open={open}>
      <summary>{title}</summary>
      {open ? children : null}
    </details>
  );
}

