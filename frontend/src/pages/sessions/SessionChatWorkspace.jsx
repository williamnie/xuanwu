import { useId, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import TurtleLoader from '../../components/TurtleLoader';
import EvidencePanel from '../../components/EvidencePanel';
import ApprovalDialog from './ApprovalDialog';
import SessionComposer from './SessionComposer';
import SessionTranscript from './SessionTranscript';
import { addSessionReference, removeSessionReference } from './sessionReferences';
import { clearSessionCommandState, createSessionCommandState } from './sessionCommands';
import { tx } from '../../i18n/tx.js';

export default function SessionChatWorkspace({
  compactOnMobile,
  detailLoading,
  detailError,
  hasOlderTurns,
  loadOlderTurns,
  selectedSession,
  selectedSessionProject,
  liveEvents,
  sessionRunning,
  turnsLoading,
  optimisticUserMessages,
  pendingApproval,
  observationNotice,
  showEvidence = true,
  navigateTo,
  approvalRequest,
  approvalSubmitting,
  currentApprovals,
  resolveApproval,
  message,
  setMessage,
  messageSettings,
  handleMessageSettingChange,
  models,
  modelsLoading,
  modelsError,
  providerCatalog,
  sending,
  interruptState,
  selectedId,
  currentQueuedMessages,
  followRunningTurn,
  setFollowRunningTurn,
  sessionComposerSuggestions,
  onSuggestionContextChange,
  messageReferenceDetails,
  setMessageReferences,
  messageReferenceValidation,
  messageCommand,
  messageCommandContext,
  commandExecuting,
  messageCommandResult,
  messageCommandError,
  setMessageCommand,
  setMessageCommandResult,
  setMessageCommandError,
  executeMessageCommand,
  sendMessage,
  interrupt,
  cancelQueuedMessage,
  retryQueuedMessage,
}) {
  const [replyOpen, setReplyOpen] = useState(false);
  const composerId = useId();
  const composerSection = useRef(null);
  const keepComposerVisible = sending || commandExecuting || Boolean(messageCommand) || Boolean(currentQueuedMessages?.length);
  const openReply = () => {
    setReplyOpen(true);
    requestAnimationFrame(() => composerSection.current?.querySelector('[contenteditable="true"], textarea')?.focus());
  };
  return (
    <div className="active-session-shell">
      <div className="client-chat-area">
        {detailLoading ? (
          <div className="session-detail-loading">
            <TurtleLoader label={tx('s.sessions.SessionChatWorkspace.1')} />
          </div>
        ) : selectedSession ? (
          <>
            {detailError ? <div className="session-detail-error" role="alert">{tx('s.sessions.SessionChatWorkspace.2')}{detailError}</div> : null}
            <SessionTranscript
              compactOnMobile={compactOnMobile}
              onOpenComposer={openReply}
              session={selectedSession}
              project={selectedSessionProject}
              liveEvents={liveEvents}
              hasOlderTurns={hasOlderTurns}
              loadOlderTurns={loadOlderTurns}
              running={sessionRunning}
              sending={sending}
              optimisticUserMessages={optimisticUserMessages}
              pendingApproval={pendingApproval}
              turnsLoading={turnsLoading}
              navigateTo={navigateTo}
            />
          </>
        ) : detailError ? (
          <div className="session-detail-error session-detail-error-empty" role="alert">{tx('s.sessions.SessionChatWorkspace.3')}{detailError}
          </div>
        ) : (
          <div className="session-empty">{tx('s.sessions.SessionChatWorkspace.4')}</div>
        )}

        {showEvidence && selectedId ? <EvidencePanel compact sessionRef={selectedId} title="Run Evidence" /> : null}

        {observationNotice ? (
          <div className="session-read-only-notice"><Eye size={13} />{observationNotice}</div>
        ) : null}
        <div className="client-chat-composer-section" data-reply-open={replyOpen || keepComposerVisible} ref={composerSection}>
            <ApprovalDialog
              request={approvalRequest}
              submitting={approvalSubmitting}
              queueCount={currentApprovals.length}
              onResolve={resolveApproval}
            />
            {compactOnMobile && !keepComposerVisible ? (
              <button
                aria-controls={composerId}
                aria-expanded={replyOpen}
                className="btn btn-secondary run-mobile-toggle"
                onClick={replyOpen ? () => setReplyOpen(false) : openReply}
                type="button"
              >
                {replyOpen ? tx('s.sessions.SessionChatWorkspace.5') : message ? tx('s.sessions.SessionChatWorkspace.6') : tx('s.sessions.SessionChatWorkspace.7')}
              </button>
            ) : null}
            <SessionComposer
            id={composerId}
            value={message}
            onChange={setMessage}
            settings={messageSettings}
            onSettingChange={handleMessageSettingChange}
            models={models}
            modelsLoading={modelsLoading}
            modelsError={modelsError}
            providerCatalog={providerCatalog}
            sending={sending}
            running={sessionRunning}
            interruptState={interruptState}
            selectedId={selectedId}
            queuedMessages={currentQueuedMessages}
            followMode={followRunningTurn}
            onFollowModeChange={setFollowRunningTurn}
            suggestions={sessionComposerSuggestions}
            onSuggestionContextChange={onSuggestionContextChange}
            referenceDetails={messageReferenceDetails}
            onAttachReference={(reference) => setMessageReferences((current) => addSessionReference(current, reference))}
            onRemoveReference={(key) => setMessageReferences((current) => removeSessionReference(current, key))}
            hasInvalidReferences={messageReferenceValidation.hasErrors}
            commandState={messageCommand}
            commandContext={messageCommandContext}
            commandExecuting={commandExecuting}
            commandResult={messageCommandResult}
            commandError={messageCommandError}
            onSelectCommand={(command) => {
              setMessageCommand(createSessionCommandState(command));
              setMessageCommandResult(null);
              setMessageCommandError('');
            }}
            onExecuteCommand={executeMessageCommand}
            onCancelCommand={() => {
              setMessageCommand(clearSessionCommandState());
              setMessageCommandError('');
            }}
            onSubmit={sendMessage}
            onStop={interrupt}
            onCancelQueuedMessage={cancelQueuedMessage}
            onRetryQueuedMessage={retryQueuedMessage}
            />
        </div>
      </div>
    </div>
  );
}
