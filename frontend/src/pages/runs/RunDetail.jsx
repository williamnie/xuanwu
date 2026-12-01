import RunCompletedTranscript from "./RunCompletedTranscript.jsx";
import { displayAgentText } from '../../utils/agentOutcome.js';
import RunSummary from './RunSummary.jsx';
import { RunLogs } from './RunEventPanels.jsx';
import { EmptyState, ErrorState } from './RunDetailPrimitives.jsx';
import { formatTime } from './runDetailFormat.js';
import { Component, useCallback, useMemo, useState } from 'react';
import { Activity, FileText, Terminal } from 'lucide-react';

import Sessions from '../Sessions.jsx';

import { runsApi } from '../../api/runs.js';
import { providerLabel, runIssueId, runStatusLabel } from './runPageModel.js';
import { mergeRunTranscriptPage, runAttemptProviderSessionRef, runTerminalNotices, selectedRunAttempt } from './runDetailModel.js';
import { tx } from '../../i18n/tx.js';

const DETAIL_SECTIONS = [
  { id: 'provider', icon: Terminal, label: tx('s.runs.RunDetail.1') },
  { id: 'summary', icon: Activity, label: tx('s.runs.RunDetail.2') },
  { id: 'logs', icon: FileText, label: tx('s.runs.RunDetail.3') },
];

export default function RunDetail({ navigateTo, run }) {
  return <RunDetailContent key={run.id} navigateTo={navigateTo} run={run} />;
}

function RunDetailContent({ navigateTo, run }) {
  const [activeSection, setActiveSection] = useState('provider');
  // 空值表示持续跟随最新尝试；只有手动切换才固定，切 Run 由 key 重置。
  const [pinnedAttemptId, setPinnedAttemptId] = useState('');
  const attempts = useMemo(() => Array.isArray(run?.attempts) ? run.attempts : [], [run]);
  const selectedAttempt = useMemo(
    () => selectedRunAttempt(run, pinnedAttemptId),
    [run, pinnedAttemptId],
  );
  const issueId = runIssueId(run);
  const providerSessionRef = runAttemptProviderSessionRef(selectedAttempt, run);

  return (
    <div className="run-detail-workspace">
      <nav aria-label={tx('s.runs.RunDetail.4')} className="run-detail-section-tabs">
        {DETAIL_SECTIONS.map(section => {
          const Icon = section.icon;
          return (
            <button
              aria-current={activeSection === section.id ? 'page' : undefined}
              key={section.id}
              onClick={() => setActiveSection(section.id)}
              type="button"
            >
              <Icon size={14} /> {section.label}
            </button>
          );
        })}
      </nav>

      {attempts.length > 1 ? (
        <div aria-label={tx('s.runs.RunDetail.5')} className="run-attempt-tabs" role="tablist">
          <span className="run-attempt-tabs-label">{tx('s.runs.RunDetail.6')}</span>
          {attempts.map(attempt => (
            <button
              aria-selected={attempt.id === selectedAttempt?.id}
              data-status={attempt.status || 'unknown'}
              key={attempt.id}
              onClick={() => setPinnedAttemptId(attempt.id)}
              role="tab"
              type="button"
            >
              <i />
              <span>{tx('s.runs.RunDetail.7')} {attempt.sequence} {tx('s.runs.RunDetail.8')}</span>
              <small>{runStatusLabel(attempt.status)}</small>
            </button>
          ))}
        </div>
      ) : null}

      <RunAttention attempt={selectedAttempt} run={run} />

      <main className={`run-detail-content ${activeSection === 'provider' ? 'provider-active' : ''}`}>
        {activeSection === 'provider' ? (
          <ProviderSessionDrillDown
            attempt={selectedAttempt}
            navigateTo={navigateTo}
            run={run}
            sessionRef={providerSessionRef}
          />
        ) : null}
        {activeSection === 'summary' ? <RunSummary attempt={selectedAttempt} issueId={issueId} run={run} /> : null}
        {activeSection === 'logs' ? <RunLogs key={selectedAttempt?.id || run.id} attempt={selectedAttempt} issueId={issueId} run={run} /> : null}
      </main>
    </div>
  );
}

function ProviderSessionDrillDown(props) {
  const { run, attempt } = props;
  const legacy = <ProviderSessionConversation {...props} />;
  return (attempt?.provider_ref?.provider || run.provider) === 'codex' &&
    ['succeeded', 'failed', 'interrupted', 'cancelled'].includes(attempt?.status)
    ? <RunCompletedTranscript key={attempt.id} run={run} attempt={attempt}>{legacy}</RunCompletedTranscript> : legacy;
}

function ProviderSessionConversation({ attempt, navigateTo, run, sessionRef }) {
  const loadTranscriptPage = useCallback(async (sessionId, input) => {
    const [page, transcript] = await Promise.all([
      runsApi.getSessionTurns(sessionId, input),
      runsApi.getRunTranscript(run.id, { attemptId: attempt?.id || '', limit: 200 }),
    ]);
    const merged = mergeRunTranscriptPage(page, transcript);
    return { ...merged, data: merged.data.map(turn => ({ ...turn, runId: run.id })) };
  }, [attempt?.id, run.id]);
  if (!sessionRef) {
    return <EmptyState icon={Terminal} text={tx('s.runs.RunDetail.9')} />;
  }
  return (
    <section className="run-provider-drilldown">
      <header>
        <div><Terminal size={15} /><strong>{providerLabel(attempt?.provider_ref?.provider || run.provider)} {tx('s.runs.RunDetail.1')}</strong></div>
        <span>{tx('s.runs.RunDetail.10')}</span>
      </header>
      <ProviderTranscriptBoundary key={sessionRef} sessionRef={sessionRef}>
        <Sessions
          compactOnMobile
          autoSelectFirstSession={false}
          navigateTo={navigateTo}
          loadTranscriptPage={(attempt?.provider_ref?.provider || run.provider) === 'codex' ? loadTranscriptPage : undefined}
          selectedSessionId={sessionRef}
          showEvidence={false}
          showSidebar={false}
        />
      </ProviderTranscriptBoundary>
    </section>
  );
}

class ProviderTranscriptBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: '' };
  }

  static getDerivedStateFromError(error) {
    return { error: error?.message || tx('s.runs.RunDetail.11') };
  }

  componentDidUpdate(previousProps) {
    if (previousProps.sessionRef !== this.props.sessionRef && this.state.error) this.setState({ error: '' });
  }

  render() {
    if (this.state.error) return <ErrorState error={this.state.error} />;
    return this.props.children;
  }
}

function RunAttention({ attempt, run }) {
  const progress = run.progress || {};
  const notices = runTerminalNotices(run, attempt);
  const waiting = progress.provider_phase === 'waiting_approval';
  if (!notices.length && !waiting && !progress.stalled?.detected) return null;
  return (
    <div className="run-attention-card run-detail-attention" role="status">
      {notices.map(notice => <span key={notice.scope}>{notice.scope === 'attempt' ? tx('s.runs.RunDetail.12') : tx('s.runs.RunDetail.13')}{tx('s.runs.RunDetail.14')}{runStatusLabel(notice.status)}{notice.reason ? ` · ${displayAgentText(notice.reason)}` : ''}</span>)}
      {waiting ? <strong>{tx('s.runs.RunDetail.15')}</strong> : null}
      {progress.stalled?.detected ? <strong>{tx('s.runs.RunDetail.16')}{progress.stalled.since ? tx('s.runs.RunDetail.17', { formatTime: formatTime(progress.stalled.since) }) : ''}</strong> : null}
    </div>
  );
}
