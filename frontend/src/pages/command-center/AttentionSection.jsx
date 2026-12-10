import SoulChange from './SoulChange.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Bot, Check, CheckCircle2, Clock3, History, MapPin, RefreshCw, ShieldCheck, ShieldX, TimerReset, Wrench, X } from 'lucide-react';
import { commandCenterApi } from '../../api/commandCenter.js';
import { eventsApi, isStreamingEvent } from '../../api/events.js';
import { useI18n } from '../../i18n/context.js';
import { MESSAGES_CHAT_INTENT, setNavigationIntent } from '../navigationIntent.js';
import { attentionView } from './attentionModel.js';
import './AttentionSection.css';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

const REFRESH_INTERVAL_MS = 30_000;

export default function AttentionSection() {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const { t } = useI18n();
  const requestRef = useRef(null);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (requestRef.current) {
      try { await requestRef.current.promise; } catch { /* owning request handles its result */ }
      return;
    }
    if (!silent) setLoading(true);
    const controller = new AbortController();
    const promise = commandCenterApi.getSummary(
      { limit: 25, sections: ['attention'] },
      { signal: controller.signal },
    );
    requestRef.current = { controller, promise };
    try {
      const response = await promise;
      const section = response?.sections?.attention;
      if (!section || section.status !== 'ok') throw new Error(section?.error?.message || tx('s.command-center.AttentionSection.1'));
      setSummary({ compatibility: response.compatibility || null, section });
      setError('');
    } catch (loadError) {
      if (loadError?.name !== 'AbortError') setError(loadError.message || tx('s.command-center.AttentionSection.2'));
    } finally {
      if (requestRef.current?.promise === promise) requestRef.current = null;
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    return () => {
      const activeRequest = requestRef.current;
      requestRef.current = null;
      activeRequest?.controller.abort();
    };
  }, [load]);
  useEffect(() => {
    const interval = window.setInterval(() => load({ silent: true }), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [load]);
  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || isStreamingEvent(event) || !(event?.type === 'approval.resolved' || String(event?.type || '').startsWith('issue.'))) return;
      timer = window.setTimeout(() => {
        timer = 0;
        load({ silent: true });
      }, 250);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [load]);

  return <section className="attention-section e2b-terminal-window" aria-busy={loading}>
    <header className="attention-section-header">
      <div><div className="attention-section-kicker"><Bot size={15} /> OPERATIONS</div><h3>{t('inbox.operations')}</h3><p>{t('inbox.operationsDetail')}</p></div>
      <div className="attention-section-header-actions"><button aria-label={t('inbox.refreshOperations')} disabled={loading} onClick={() => load()} type="button"><RefreshCw className={loading ? 'is-spinning' : ''} size={15} /></button></div>
    </header>
    {error ? <State error={error} onRetry={() => load()} /> : loading && !summary ? <State loading /> : null}
    {summary ? <PiOperationsSummary operations={summary.section.operations} recentHistory={summary.section.recent_history} /> : null}
  </section>;
}

export function AttentionCard({ item, navigateTo, onReviewApproval, onSubmit, submitting }) {
  const { t } = useI18n();
  const view = attentionView(item);
  const details = item.details || {};
  const review = details.inbox_review;
  const pending = (action) => submitting === `${item.id}:${action}`;
  const openReview = () => {
    setNavigationIntent(MESSAGES_CHAT_INTENT, { chatId: review.chat_id, reviewId: review.attention_item_id });
    navigateTo('messages');
  };
  return <article className="ds-request-card" data-tone={item.type === 'failure' ? 'error' : 'warning'}>
    <span className="dot" />
    <div className="attention-request-content">
      <div className="kind">{view.typeLabel} · {details.state_label || view.statusLabel}</div>
      <div className="title">{review ? t('inbox.reviewTitle', { chat: review.chat_label, count: review.message_count }) : details.title || item.summary}</div>
      <div className="detail">{review ? t('inbox.reviewInstructions') : details.description || view.actionLabel}</div>
      <SoulChange change={details.soul_change} />
      {details.notification?.delivery === 'sent' ? <div className="detail">{t('inbox.sent')}</div> : null}
      <details className="attention-request-facts"><summary>{t('inbox.details')}</summary>
        <div className="attention-request-facts-body">
          {details.diagnostic && details.diagnostic !== details.title ? <code className="attention-card-diagnostic">{details.diagnostic}</code> : null}
          <div className="attention-card-facts"><span><MapPin size={13} />{details.location || 'Runner'}</span><span><Clock3 size={13} />{formatTime(details.first_seen_at || item.created_at)}</span><span><Wrench size={13} />{details.component || details.source || 'Attention'}</span></div>
          {!review ? <div className="detail">{t('inbox.nextAction')}{tx('s.command-center.AttentionSection.3')}{details.user_action || view.actionLabel}</div> : null}
          {details.pi_action ? <div className="detail">{t('inbox.assistantAction')}{tx('s.command-center.AttentionSection.3')}{details.pi_action}</div> : null}
        </div>
      </details>
    </div>
    <div className="actions">
      {review && navigateTo ? <button className="btn btn-secondary" onClick={openReview} type="button">{t('inbox.openReview')} <ArrowUpRight size={13} /></button> : null}
      {view.canAcknowledge ? <button className="btn btn-secondary" disabled={Boolean(submitting)} onClick={() => onSubmit(item, 'acknowledge')} type="button"><Check size={13} />{pending('acknowledge') ? t('inbox.submitting') : t(review ? 'inbox.markReviewed' : 'inbox.acknowledge')}</button> : null}
      {view.canSnooze ? <button className="btn btn-secondary" disabled={Boolean(submitting)} onClick={() => onSubmit(item, 'snooze')} type="button"><TimerReset size={13} />{pending('snooze') ? t('inbox.submitting') : t('inbox.snooze')}</button> : null}
      {item.type === 'approval_required' ? <button className="btn btn-secondary" onClick={() => onReviewApproval(item)} type="button">{t('inbox.reviewApproval')} <ShieldCheck size={13} /></button>
        : !review ? <a className="btn btn-secondary" href={item.links?.self} rel="noreferrer noopener" target="_blank">{t('inbox.sourceFacts')} <ArrowUpRight size={13} /></a> : null}
    </div>
  </article>;
}

function PiOperationsSummary({ operations, recentHistory }) {
  const { t } = useI18n();
  const summary = operations?.summary || {};
  const active = operations?.active || [];
  const history = recentHistory || [];
  return <section className="pi-operations-summary">
    <header>
      <div><Bot size={14} /><span><strong>{tx('s.command-center.AttentionSection.4')}</strong><small>{tx('s.command-center.AttentionSection.5')}</small></span></div>
      <span className="pi-operations-state"><CheckCircle2 size={14} />{t('inbox.operationsOnly')}</span>
    </header>
    <div className="pi-operations-metrics">
      <Metric label={tx('s.command-center.AttentionSection.6')} value={summary.alerts_detected} />
      <Metric label={tx('s.command-center.AttentionSection.7')} value={summary.alerts_recovered} success />
      <Metric label={tx('s.command-center.AttentionSection.8')} value={summary.session_recoveries} success />
      <Metric label={tx('s.command-center.AttentionSection.9')} value={summary.issue_retries_recovered} success />
    </div>
    {active.length > 0 ? <div className="pi-operations-active"><strong><Bot size={13} /> {tx('s.command-center.AttentionSection.10')} {active.length} {tx('s.command-center.AttentionSection.11')}</strong>{active.map(item => <span key={item.id}>{item.details?.title || item.summary} · {item.details?.location}</span>)}</div> : null}
    {history.length > 0 ? <details className="pi-operations-history"><summary><History size={13} /> {tx('s.command-center.AttentionSection.12')} {history.length} {tx('s.command-center.AttentionSection.11')}</summary>{history.map(item => <span key={item.alert_id}>{item.title} · {item.location} · {formatTime(item.last_seen_at)}</span>)}</details> : null}
    <footer>{tx('s.command-center.AttentionSection.13')}</footer>
  </section>;
}

function Metric({ label, success = false, value = 0 }) {
  return <div className={success ? 'success' : ''}><strong>{value ?? 0}</strong><span>{label}</span></div>;
}

function formatTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false })) : tx('s.command-center.AttentionSection.14');
}

export function ApprovalDetail({ approval, onClose, onResolve, submitting }) {
  const { t } = useI18n();
  const attention = approval.detail?.attention;
  const decisions = approval.detail?.decisions || [];
  return <section className="approval-detail" aria-live="polite" aria-label={t('inbox.reviewApproval')} role="dialog" aria-modal="true">
    <header><div><span><ShieldCheck size={14} /> Approval detail</span><h3>{attention?.summary || tx('s.command-center.AttentionSection.15')}</h3></div><button aria-label={tx('s.command-center.AttentionSection.16')} onClick={onClose} type="button"><X size={16} /></button></header>
    {approval.loading ? <div className="approval-detail-state"><RefreshCw className="is-spinning" size={16} />{tx('s.command-center.AttentionSection.17')}</div> : approval.error ? <div className="approval-detail-state error"><AlertTriangle size={16} />{approval.error}</div> : <>
      {decisions.map(target => {
        const gate = target.gate || {};
        const actionable = target.status === 'pending' || target.status === 'proposed' || target.status === 'delivered' || target.status === 'resolve_failed';
        const canApprove = gate.can_approve !== false;
        return <div className="approval-decision-target" key={target.ref}>
          <div className="approval-detail-grid">
            <ApprovalFact label="Decision" value={target.ref} /><ApprovalFact label="Risk" value={target.risk} />
            <ApprovalFact label="Kind" value={target.kind} /><ApprovalFact label="Status" value={target.status} />
            <ApprovalFact label="Gate layer" value={gateLayerLabel(gate.blocked_layer)} />
            <ApprovalFact label="Reason code" value={gate.reason_code} />
            <ApprovalFact label="Scope" value={formatGateScope(gate.scope)} />
            <ApprovalFact label="Authorization" value={authorizationSourceLabel(gate.authorization_source)} />
            <ApprovalFact label="Freshness" value={gateFreshnessLabel(gate.freshness)} />
            <ApprovalFact label="Expires" value={formatGateExpiry(gate.expires_at)} />
          </div>
          <SoulChange change={target.soul_change} />
          <p>{gate.reason || target.summary}</p>
          <p>{gate.user_action || tx('s.command-center.AttentionSection.18')}</p>
          {target.actions?.length ? <div className="proposal-actions-list">{target.actions.map(action => <div className="proposal-action-row" key={action.id}><strong>{action.type}</strong><small>{action.risk} · {action.status}</small><span>{action.summary}</span></div>)}</div> : null}
          {actionable ? <footer>
            <span>{gate.user_action || tx('s.command-center.AttentionSection.19')}</span>
            <button disabled={Boolean(submitting)} onClick={() => onResolve('reject', target)} type="button"><ShieldX size={14} />{tx('s.command-center.AttentionSection.20')}</button>
            {target.kind === 'pi_action' && ['host.shell_exec', 'mcp.tool.call'].includes(target.action_type) && target.always_allow_program ? <button disabled={Boolean(submitting) || !canApprove} onClick={() => onResolve('approve_always', target)} type="button"><ShieldCheck size={14} />{tx('s.command-center.AttentionSection.21')} {target.always_allow_program}</button> : null}
            <button className="approve" disabled={Boolean(submitting) || !canApprove} onClick={() => onResolve('approve', target)} type="button"><ShieldCheck size={14} />{tx('s.command-center.AttentionSection.22')}</button>
          </footer> : null}
        </div>;
      })}
    </>}
  </section>;
}

function ApprovalFact({ label, value }) { return <div><small>{label}</small><strong>{value || '—'}</strong></div>; }

function gateLayerLabel(layer) {
  return ({
    action_gate: tx('s.command-center.AttentionSection.23'),
    completion_gate: tx('s.command-center.AttentionSection.24'),
    mcp_policy: tx('s.command-center.AttentionSection.25'),
    provider_execution_policy: tx('s.command-center.AttentionSection.26'),
    source_policy: tx('s.command-center.AttentionSection.27'),
  })[layer] || layer || tx('s.command-center.AttentionSection.28');
}

function authorizationSourceLabel(source) {
  return ({
    current_runner_chat_turn: tx('s.command-center.AttentionSection.29'),
    deterministic_policy: tx('s.command-center.AttentionSection.30'),
    human_approval: tx('s.command-center.AttentionSection.31'),
    provider_callback: tx('s.command-center.AttentionSection.32'),
    source_policy: tx('s.command-center.AttentionSection.33'),
    supervisor_policy: tx('s.command-center.AttentionSection.34'),
  })[source] || source || tx('s.command-center.AttentionSection.28');
}

function gateFreshnessLabel(freshness) {
  return ({ current: tx('s.command-center.AttentionSection.35'), expired: tx('s.command-center.AttentionSection.36'), stale: tx('s.command-center.AttentionSection.37'), terminal: tx('s.command-center.AttentionSection.38') })[freshness] || freshness || tx('s.command-center.AttentionSection.39');
}

function formatGateScope(scope) {
  const entries = Object.entries(scope || {});
  return entries.length > 0
    ? entries.map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`).join(' · ')
    : tx('s.command-center.AttentionSection.40');
}

function formatGateExpiry(value) {
  const timestamp = Date.parse(value || '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false })) : tx('s.command-center.AttentionSection.41');
}

function State({ error = '', loading = false, onRetry }) {
  const { t } = useI18n();
  if (error) return <div className="attention-state error" role="alert"><AlertTriangle size={16} /><span>{error}</span><button onClick={onRetry} type="button">{t('inbox.retry')}</button></div>;
  if (loading) return <div className="attention-state"><RefreshCw className="is-spinning" size={16} /><strong>{t('inbox.loadingOperations')}</strong></div>;
  return null;
}
