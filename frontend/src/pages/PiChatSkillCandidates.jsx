import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Trash2 } from 'lucide-react';
import { skillCandidatesApi } from '../api/skillCandidates.js';
import { message } from '../store/toastStore.js';
import { skillCandidateViews } from './piChatPendingActions.js';
import { SkillCandidateReviseButton, SkillCandidateReviseForm, SkillCandidateRevisionNote } from './skills/SkillCandidateRevise.jsx';
import './command-center/TaskRequestsSection.css';
import './skills/BusinessSkillsPanel.css';
import { tx } from '../i18n/tx.js';

const ACTIVE_POLL_MS = 3_000;
const IDLE_POLL_MS = 15_000;

/** ADR-XW-0101：玄武在本会话起草的候选技能。留下 = 安装并授权；删除 = 驳回；要改就继续跟玄武说。 */
export function PiChatSkillCandidates({ conversationId, sending }) {
  const { candidates, decide, busyId, reload } = useSkillCandidates(conversationId, sending);
  if (!conversationId || candidates.length === 0) return null;
  return (
    <section className="pi-chat-pending-actions" aria-label={tx('s.PiChatSkillCandidates.1')}>
      {candidates.map(item => <SkillCandidateCard busy={busyId === item.id} candidate={item} disabled={Boolean(busyId)} key={item.id} onDecide={decide} onRevised={reload} />)}
    </section>
  );
}

export function SkillCandidateCard({ candidate, busy = false, disabled = false, onDecide, onRevised }) {
  const [revising, setRevising] = useState(false);
  return (
    <article className="ds-request-card pi-chat-pending-action">
      <span className="dot" aria-hidden="true" />
      <div className="pi-chat-pending-action-content">
        <div className="kind">{candidate.kind}</div>
        <div className="title">{candidate.title}</div>
        {candidate.summary ? <div className="detail">{candidate.summary}</div> : null}
        <details className="pi-chat-candidate-details">
          <summary>{tx('s.PiChatSkillCandidates.2')}</summary>
          <code className="pi-chat-pending-action-command">{candidate.skillMd}</code>
          {candidate.actionsJson ? <code className="pi-chat-pending-action-command">{candidate.actionsJson}</code> : <div className="pi-chat-pending-action-meta"><span className="kind">TYPE</span><span>{tx('s.PiChatSkillCandidates.3')}</span></div>}
        </details>
        <SkillCandidateRevisionNote revision={candidate.revision} />
        {revising ? <SkillCandidateReviseForm candidateId={candidate.id} onCancel={() => setRevising(false)} onSubmitted={() => { setRevising(false); onRevised?.(); }} /> : null}
      </div>
      <div className="actions">
        <SkillCandidateReviseButton disabled={disabled || candidate.revision?.status === 'revising'} onToggle={() => setRevising(value => !value)} open={revising} />
        <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecide?.(candidate, 'remove')} type="button"><Trash2 size={14} />{tx('s.PiChatSkillCandidates.4')}</button>
        <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecide?.(candidate, 'keep')} type="button"><Check size={14} />{busy ? tx('s.PiChatSkillCandidates.5') : tx('s.PiChatSkillCandidates.6')}</button>
      </div>
    </article>
  );
}

function useSkillCandidates(conversationId, sending) {
  const [candidates, setCandidates] = useState([]);
  const [busyId, setBusyId] = useState('');
  const loadingRef = useRef(false);
  const currentRef = useRef(conversationId);
  useEffect(() => { currentRef.current = conversationId; }, [conversationId]);

  const load = useCallback(async () => {
    if (!conversationId || loadingRef.current) return;
    loadingRef.current = true;
    try {
      const response = await skillCandidatesApi.list({ status: 'draft', conversationId });
      if (currentRef.current === conversationId) setCandidates(skillCandidateViews(response?.candidates));
    } catch {
      // 读失败不打扰对话；下一次轮询会重试。
    } finally {
      loadingRef.current = false;
    }
  }, [conversationId]);

  useEffect(() => {
    setCandidates([]);
    load();
  }, [load]);

  useEffect(() => {
    if (!conversationId) return undefined;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, sending || candidates.some(item => item.revision?.status === 'revising') ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(interval);
  }, [candidates, conversationId, load, sending]);

  const decide = useCallback(async (candidate, action) => {
    if (busyId) return;
    setBusyId(candidate.id);
    try {
      const result = action === 'keep' ? await skillCandidatesApi.keep(candidate.proposalId) : await skillCandidatesApi.remove(candidate.proposalId);
      const failed = (result?.executions || []).find(item => item?.execution_status === 'failed');
      if (failed) message.error(failed.error || tx('s.PiChatSkillCandidates.7'));
      else message.success(action === 'keep' ? tx('s.PiChatSkillCandidates.8') : tx('s.PiChatSkillCandidates.9'));
      setCandidates(current => current.filter(item => item.id !== candidate.id));
    } catch (error) {
      message.error(error?.message || tx('s.PiChatSkillCandidates.10'));
    } finally {
      setBusyId('');
      load();
    }
  }, [busyId, load]);

  return { candidates, busyId, decide, reload: load };
}
