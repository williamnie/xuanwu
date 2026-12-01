import { runPhaseLabel } from './runPhaseLabels.js';
import { useState } from 'react';
import { ArrowUpRight, CircleStop, Play, RotateCcw } from 'lucide-react';
import RunHistoryPicker from './RunHistoryPicker.jsx';
import { runsApi } from '../../api/runs.js';
import { message as toast } from '../../store/toastStore';
import {
  buildRunControlPayload,
  runAvailableActions,
  runIssueId,
  runStatusLabel,
  providerLabel,
} from './runPageModel.js';
import { tx } from '../../i18n/tx.js';

// 执行记录页与任务详情共用的执行头部：状态、所属任务与受审计的中断 / 继续 / 重试。
// 任务已有任务级“重试”时由调用方关闭执行级重试，避免同屏出现两个含义不同的重试。
export default function RunContextBar({ allowRetry = true, navigateTo, onRunChanged, canSwitchRuns = false, run, showWorkLink = true }) {
  const [pendingAction, setPendingAction] = useState('');
  const [resumePrompt, setResumePrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const actions = runAvailableActions(run);
  const issueId = runIssueId(run);

  const controlRun = async (action) => {
    if (submitting || (action === 'resume' && !resumePrompt.trim())) return;
    setSubmitting(true);
    try {
      const eventId = `runs-ui:${action}:${randomEventId()}`;
      const response = await runsApi.controlRun(run.id, action, buildRunControlPayload(run, action, {
        eventId,
        prompt: resumePrompt,
      }));
      onRunChanged(response.run);
      setPendingAction('');
      setResumePrompt('');
      toast.success(action === 'interrupt' ? tx('s.runs.RunContextBar.1') : action === 'resume' ? tx('s.runs.RunContextBar.2') : tx('s.runs.RunContextBar.3'));
    } catch (controlError) {
      toast.error(controlError.message || tx('s.runs.RunContextBar.4'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="run-context-bar">
      <div className="run-context-main">
        <div className="run-context-title-row">
          <span className={`run-context-status ${run.status || 'unknown'}`}>{runStatusLabel(run.status)}</span>
          <strong>{showWorkLink ? run.work_title || tx('s.runs.RunContextBar.5') : tx('s.runs.RunContextBar.6', { value: run.sequence || '?' })}</strong>
          {showWorkLink && run.work_id ? (
            <button className="run-work-link" onClick={() => navigateTo?.('tasks', run.work_id, '', '', { runId: run.id })} type="button">{tx('s.runs.RunContextBar.7')}{issueId ? ` #${issueId}` : ''} <ArrowUpRight size={13} />
            </button>
          ) : null}
        </div>
        <div className="run-context-meta">
          <span>{providerLabel(run.provider)}</span>
          {canSwitchRuns && run.work_id ? (
            <RunHistoryPicker run={run} onSelect={id => navigateTo?.('runs', null, id)} />
          ) : showWorkLink ? <span>{tx('s.runs.RunContextBar.8')} {run.sequence || '?'} {tx('s.runs.RunContextBar.9')}</span> : null}
          <span>{tx('s.runs.RunContextBar.10')} {run.progress?.attempt_sequence || run.attempt_count || '?'}</span>
          <span>{tx('s.runs.RunContextBar.11')}{runPhaseLabel(run.progress?.provider_phase || run.progress?.phase)}</span>
          {run.progress?.stalled?.detected ? <span className="run-context-warning">{tx('s.runs.RunContextBar.12')}</span> : null}
        </div>
      </div>

      <div className="run-context-actions">
        {actions.interrupt ? (
          <button onClick={() => setPendingAction('interrupt')} type="button"><CircleStop size={13} /> {tx('s.runs.RunContextBar.13')}</button>
        ) : null}
        {actions.resume ? (
          <button onClick={() => setPendingAction('resume')} type="button"><Play size={13} /> {tx('s.runs.RunContextBar.14')}</button>
        ) : null}
        {allowRetry && actions.retry ? (
          <button onClick={() => setPendingAction('retry')} type="button"><RotateCcw size={13} /> {tx('s.runs.RunContextBar.15')}</button>
        ) : null}
      </div>

      {pendingAction ? (
        <div className="run-control-confirm" role="group" aria-label={tx('s.runs.RunContextBar.16', { actionLabel: actionLabel(pendingAction) })}>
          {pendingAction === 'resume' ? (
            <textarea
              autoFocus
              onChange={event => setResumePrompt(event.target.value)}
              placeholder={tx('s.runs.RunContextBar.17')}
              rows={2}
              value={resumePrompt}
            />
          ) : (
            <span>{tx('s.runs.RunContextBar.18')}{pendingAction === 'interrupt' ? tx('s.runs.RunContextBar.19') : tx('s.runs.RunContextBar.20')}{tx('s.runs.RunContextBar.21')}</span>
          )}
          <div>
            <button disabled={submitting} onClick={() => setPendingAction('')} type="button">{tx('s.runs.RunContextBar.22')}</button>
            <button
              className="run-control-primary"
              disabled={submitting || (pendingAction === 'resume' && !resumePrompt.trim())}
              onClick={() => controlRun(pendingAction)}
              type="button"
            >
              {submitting ? tx('s.runs.RunContextBar.23') : tx('s.runs.RunContextBar.24')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function actionLabel(action) {
  return action === 'interrupt' ? tx('s.runs.RunContextBar.13') : action === 'resume' ? tx('s.runs.RunContextBar.14') : tx('s.runs.RunContextBar.15');
}

function randomEventId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
