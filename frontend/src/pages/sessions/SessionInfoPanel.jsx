import { useState } from 'react';
import { ExternalLink, Info, Loader2, Plus } from 'lucide-react';
import { workApi } from '../../api/work.js';
import { message as toast } from '../../store/toastStore';
import { buildSessionIssuePayload } from './sourceIssue';
import { tx } from '../../i18n/tx.js';

export function SessionInfoPopover({ session, provider, sessionId, model, navigateTo }) {
  const linkedIssue = session?.linked_issue || null;
  const sourceIssues = session?.source_issues || [];
  const tokens = tokenSummary(session?.token_usage);
  const credits = creditsSummary(session?.credits);
  const versions = versionSummary(session);
  return (
    <details className="session-info-popover">
      <summary className="session-info-trigger" title={tx('s.sessions.SessionInfoPanel.1')} aria-label={tx('s.sessions.SessionInfoPanel.1')}>
        <Info size={14} />
      </summary>
      <div className="session-info-panel">
        <div className="session-info-section">
          <span className="session-info-section-title">Session</span>
          <InfoRow label="ID" value={<code>{displayValue(sessionId)}</code>} />
          <InfoRow label="Coding tool" value={displayValue(provider)} />
          <InfoRow label="Model" value={displayValue(model, tx('s.sessions.SessionInfoPanel.2'))} />
          {versions.map((item) => <InfoRow key={item.label} label={item.label} value={item.value} />)}
        </div>
        <div className="session-info-section">
          <span className="session-info-section-title">{tx('s.sessions.SessionInfoPanel.3')}</span>
          {linkedIssue ? (
            <>
              <InfoRow label="Issue" value={`#${linkedIssue.id} ${linkedIssue.title || tx('s.sessions.SessionInfoPanel.4')}`} />
              <InfoRow label="Status" value={displayValue(linkedIssue.status)} />
            </>
          ) : (
            <div className="session-info-empty">{tx('s.sessions.SessionInfoPanel.5')}</div>
          )}
        </div>
        <div className="session-info-section">
          <span className="session-info-section-title">{tx('s.sessions.SessionInfoPanel.6')}</span>
          {sourceIssues.length > 0 ? (
            sourceIssues.map((issue) => (
              <button
                key={issue.id}
                type="button"
                className="session-source-issue-link"
                onClick={() => navigateTo?.('issues', issue.id)}
              >
                <span>#{issue.id} {issue.title || tx('s.sessions.SessionInfoPanel.4')}</span>
                <ExternalLink size={13} />
              </button>
            ))
          ) : (
            <div className="session-info-empty">{tx('s.sessions.SessionInfoPanel.7')}</div>
          )}
        </div>
        <div className="session-info-section">
          <span className="session-info-section-title">{tx('s.sessions.SessionInfoPanel.8')}</span>
          {tokens ? (
            <>
              <InfoRow label="Total" value={tokens.total} />
              <InfoRow label="Last turn" value={tokens.last} />
              <InfoRow label="Input / Output" value={`${tokens.input} / ${tokens.output}`} />
              <InfoRow label="Reasoning" value={tokens.reasoning} />
              {tokens.capturedAt && <InfoRow label="Updated" value={tokens.capturedAt} />}
            </>
          ) : (
            <div className="session-info-empty">{tx('s.sessions.SessionInfoPanel.9')}</div>
          )}
        </div>
        {session?.provider === 'qoder' ? (
          <div className="session-info-section">
            <span className="session-info-section-title">Qoder Credits</span>
            {credits ? (
              <>
                {credits.session && <InfoRow label="Session" value={credits.session} />}
                {credits.lastRequest && <InfoRow label="Last request" value={credits.lastRequest} />}
                {credits.observed && <InfoRow label="Observed requests" value={credits.observed} />}
                <InfoRow label="Provenance" value={credits.provenance} />
                <InfoRow label="Money" value={tx('s.sessions.SessionInfoPanel.10')} />
              </>
            ) : (
              <div className="session-info-empty">{tx('s.sessions.SessionInfoPanel.11')}</div>
            )}
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function CreateSessionIssueButton({ session, project, navigateTo }) {
  const [creating, setCreating] = useState(false);

  const createIssue = async () => {
    if (creating) return;
    if (!project?.id) {
      toast.error(tx('s.sessions.SessionInfoPanel.12'));
      return;
    }
    setCreating(true);
    try {
      const selectedText = window.getSelection?.().toString() || '';
      const issue = await workApi.createIssue(buildSessionIssuePayload(session, project, { selectedText }));
      toast.success(tx('s.sessions.SessionInfoPanel.13', { id: issue.id }));
      navigateTo?.('issues', issue.id);
    } catch (err) {
      toast.error(err.message || tx('s.sessions.SessionInfoPanel.14'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <button
      type="button"
      className="session-source-issue-button"
      onClick={createIssue}
      disabled={creating}
      title={tx('s.sessions.SessionInfoPanel.15')}
    >
      {creating ? <Loader2 className="animate-spin" size={13} /> : <Plus size={13} />}{tx('s.sessions.SessionInfoPanel.15')}</button>
  );
}

function InfoRow({ label, value }) {
  return (
    <div className="session-info-row">
      <span className="session-info-label">{label}</span>
      <span className="session-info-value">{value}</span>
    </div>
  );
}

function displayValue(value, fallback = tx('s.sessions.SessionInfoPanel.2')) {
  const text = String(value || '').trim();
  return text || fallback;
}

function formatTokenNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? new Intl.NumberFormat('zh-CN').format(number) : '0';
}

function tokenSummary(usage) {
  const total = usage?.total_token_usage || {};
  const last = usage?.last_token_usage || {};
  if (!usage || (!total.total_tokens && !last.total_tokens)) return null;
  return {
    total: formatTokenNumber(total.total_tokens),
    last: formatTokenNumber(last.total_tokens),
    input: formatTokenNumber(total.input_tokens),
    output: formatTokenNumber(total.output_tokens),
    reasoning: formatTokenNumber(total.reasoning_output_tokens),
    capturedAt: usage.captured_at || '',
  };
}

function creditsSummary(credits) {
  if (!credits || typeof credits !== 'object') return null;
  const session = finiteCredit(credits.session?.value);
  const lastRequest = finiteCredit(credits.last_request?.value);
  const observed = finiteCredit(credits.observed_requests?.value);
  if (session === null && lastRequest === null && observed === null) return null;
  return {
    session: session === null ? '' : tx('s.sessions.SessionInfoPanel.16', { formatCredit: formatCredit(session) }),
    lastRequest: lastRequest === null ? '' : formatCredit(lastRequest),
    observed: observed === null ? '' : `${formatCredit(observed)} / ${Number(credits.observed_requests?.count || 0)} requests`,
    provenance: credits.session?.provenance || credits.observed_requests?.provenance || credits.last_request?.provenance || 'unknown',
  };
}

function finiteCredit(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function formatCredit(value) {
  return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 }).format(value)} Credits`;
}

function versionSummary(session) {
  return [
    { label: 'Coding tool version', value: session?.provider_version },
    { label: 'SDK version', value: session?.sdk_version },
    { label: 'CLI version', value: session?.cli_version },
    { label: 'Protocol', value: session?.protocol_version },
  ].filter((item) => String(item.value || '').trim());
}
