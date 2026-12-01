import { providerLabel } from './sessionPageRuntime';
import { useMemo, useCallback, useId, useState } from 'react';
import { codexAppThreadUrl } from './codexAppLink.js';
import { buildSessionResumeCommand, markdownFilenameForSession, sessionToMarkdown } from './sessionMarkdownExport.js';
import { message as toast } from '../../store/toastStore';
import { ExternalLink } from 'lucide-react';
import { CreateSessionIssueButton, SessionInfoPopover } from './SessionInfoPanel';
import { herdrResumeNote, sessionNativeTerminal } from '../nativeTerminalModel.js';
import { tx } from '../../i18n/tx.js';

export function SessionTranscriptHeader({ compactOnMobile, onOpenComposer, session, project, running, working, pendingApproval, navigateTo }) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsId = useId();
  const provider = providerLabel(session?.provider);
  const providerSessionId = session?.provider_session_id || session?.sessionId || session?.id || '';
  const codexAppUrl = useMemo(() => codexAppThreadUrl(session), [session]);
  // herdr 终端仍在运行时不导出 resume 命令，避免与原生终端双写同一会话。
  const resume = useMemo(() => {
    const note = herdrResumeNote(session);
    return note ? { action: 'runner', command: '', note } : buildSessionResumeCommand(session);
  }, [session]);
  const model = session?.model || '';
  const native = useMemo(() => sessionNativeTerminal(session), [session]);
  const copyResumeCommand = useCallback(async () => {
    if (!resume.command) {
      toast.warning(resume.note);
      return;
    }
    try {
      await copyTextToClipboard(resume.command);
      toast.success(tx('s.sessions.SessionTranscriptHeader.1', { provider }));
    } catch (err) {
      toast.error(err.message || tx('s.sessions.SessionTranscriptHeader.2'));
    }
  }, [provider, resume]);

  const continueInRunner = useCallback(() => {
    onOpenComposer?.();
    toast.info(resume.note);
  }, [onOpenComposer, resume.note]);

  const downloadMarkdown = useCallback(() => {
    try {
      downloadTextFile(markdownFilenameForSession(session), sessionToMarkdown(session, { project, running }));
      toast.success(tx('s.sessions.SessionTranscriptHeader.3'));
    } catch (err) {
      toast.error(err.message || tx('s.sessions.SessionTranscriptHeader.4'));
    }
  }, [project, running, session]);

  const openCodexApp = useCallback(() => {
    if (!codexAppUrl) {
      toast.warning(tx('s.sessions.SessionTranscriptHeader.5'));
      return;
    }
    window.location.href = codexAppUrl;
    toast.info(tx('s.sessions.SessionTranscriptHeader.6'));
  }, [codexAppUrl]);

  return (
      <div className="session-runtime-header" data-tools-open={toolsOpen}>
        <div className="session-runtime-meta">
          <span>{provider}</span>
          <code title={providerSessionId}>{providerSessionId}</code>
          {native ? (
            <span title={native.hint}>
              Terminal: herdr{native.live ? <> · pane <code>{native.pane}</code></> : tx('s.sessions.SessionTranscriptHeader.7')}{native.adopted ? tx('s.sessions.SessionTranscriptHeader.8') : ''}
            </span>
          ) : null}
        </div>
        <RuntimeStatusPill running={working} pendingApproval={pendingApproval} />
        {compactOnMobile ? (
          <button aria-controls={toolsId} aria-expanded={toolsOpen} className="btn btn-secondary run-mobile-toggle" onClick={() => setToolsOpen(!toolsOpen)} type="button">
            {toolsOpen ? tx('s.sessions.SessionTranscriptHeader.9') : tx('s.sessions.SessionTranscriptHeader.10')}
          </button>
        ) : null}
        <div className="session-runtime-actions" id={toolsId}>
          <div className="session-export-actions">
            {codexAppUrl ? (
              <button type="button" onClick={openCodexApp} title={tx('s.sessions.SessionTranscriptHeader.11')}>
                <ExternalLink size={13} />{tx('s.sessions.SessionTranscriptHeader.12')}</button>
            ) : null}
            {resume.command ? (
              <button type="button" onClick={copyResumeCommand} title={tx('s.sessions.SessionTranscriptHeader.13', { provider })}>{tx('s.sessions.SessionTranscriptHeader.14')}</button>
            ) : (
              <button type="button" onClick={continueInRunner} title={resume.note}>{tx('s.sessions.SessionTranscriptHeader.15')}</button>
            )}
            <button type="button" onClick={downloadMarkdown}>{tx('s.sessions.SessionTranscriptHeader.16')}</button>
          </div>
          <CreateSessionIssueButton session={session} project={project} navigateTo={navigateTo} />
          <SessionInfoPopover
            session={session}
            provider={provider}
            sessionId={providerSessionId}
            model={model}
            navigateTo={navigateTo}
          />
        </div>
      </div>
  );
}

export function RuntimeStatusPill({ running, pendingApproval }) {
  const status = pendingApproval ? 'approval' : running ? 'running' : 'idle';
  const label = pendingApproval ? tx('s.sessions.SessionTranscriptHeader.17') : running ? tx('s.sessions.SessionTranscriptHeader.18') : tx('s.sessions.SessionTranscriptHeader.19');
  return (
    <span className={`runtime-status-pill ${status}`}>
      <span className="runtime-status-dot" />
      {label}
    </span>
  );
}

async function copyTextToClipboard(text) {
  if (window.navigator?.clipboard?.writeText) {
    try {
      await window.navigator.clipboard.writeText(text);
      return;
    } catch {
      // 部分自动化/非安全上下文会拒绝 Clipboard API，继续走 textarea fallback。
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error(tx('s.sessions.SessionTranscriptHeader.20'));
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.URL.revokeObjectURL(url);
}
