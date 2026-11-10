import { ChevronDown, ChevronUp, MessageCircleMore, Minimize2, Paperclip, ShieldCheck } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { assistantApi } from '../api/assistant.js';
import { workApi } from '../api/work.js';
import { useI18n } from '../i18n/context.js';
import { selectProjects, useDataStore } from '../store/dataStore.js';
import { message } from '../store/toastStore.js';
import {
  GLOBAL_COMPOSER_PERMISSION_MODES,
  addGlobalComposerReference,
  attachGlobalComposerPageReference,
  buildGlobalComposerPageReference,
  buildGlobalComposerReferenceDetails,
  buildGlobalComposerSubmission,
  buildGlobalComposerSuggestions,
  isGlobalAskComposerVisible,
  removeGlobalComposerReference,
  syncGlobalComposerPageReference,
} from './globalAskComposerModel.js';
import './GlobalAskComposer.css';

// 折叠条每个页面都挂着；富文本输入器（约 480KB）和任务列表只在展开后才需要。
const SessionComposer = lazy(() => import('../pages/sessions/SessionComposer.jsx'));

const GLOBAL_COMPOSER_SETTINGS = {
  approvalPolicy: 'danger-only',
  model: '',
  reasoningEffort: '',
  sandbox: 'workspace-write',
};

export default function GlobalAskComposer({
  currentPage,
  onConversationReady,
  onOpenAskXuanwu,
  pageContext = null,
  selectedHandoffId = '',
  selectedRunId = '',
  selectedSessionId = '',
}) {
  const { t } = useI18n();
  const projects = useDataStore(selectProjects);
  const [works, setWorks] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [permissionMode, setPermissionMode] = useState('controlled');
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const visible = isGlobalAskComposerVisible(currentPage, pageContext);
  const pageReference = useMemo(() => buildGlobalComposerPageReference({
    currentPage,
    pageContext,
    selectedHandoffId,
    selectedRunId,
    selectedSessionId,
  }, works), [
    currentPage,
    pageContext,
    selectedHandoffId,
    selectedRunId,
    selectedSessionId,
    works,
  ]);
  const [references, setReferences] = useState(() => [pageReference]);

  useEffect(() => {
    if (!expanded) return undefined;
    let active = true;
    workApi.getWorks()
      .then(response => {
        if (active) setWorks(response?.items || []);
      })
      .catch(() => {
        // Work mentions degrade to project/page context; the composer itself remains usable.
      });
    return () => { active = false; };
  }, [expanded]);

  useEffect(() => {
    setReferences(current => syncGlobalComposerPageReference(current, prompt, pageReference));
  }, [pageReference, prompt]);

  const suggestions = useMemo(
    () => buildGlobalComposerSuggestions(projects, works),
    [projects, works],
  );
  const referenceDetails = useMemo(
    () => buildGlobalComposerReferenceDetails(references, projects, works),
    [projects, references, works],
  );
  const attachedPage = references.find(reference => reference.type === 'page');
  const pageContextCurrent = attachedPage?.key === pageReference.key;

  if (!visible) return null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (sending || !prompt.trim()) return;
    setSending(true);
    try {
      const submission = buildGlobalComposerSubmission({ permissionMode, prompt, references });
      const conversation = await assistantApi.createPiConversation(submission.conversation);
      await assistantApi.sendPiConversationMessage(conversation.id, submission.message);
      setPrompt('');
      setReferences([pageReference]);
      message.success(t('chat.globalSent'));
      onConversationReady?.(conversation.id);
    } catch (error) {
      message.error(error.message || t('chat.globalSendError'));
    } finally {
      setSending(false);
    }
  };

  const runtimeControls = (
    <GlobalComposerControls
      attached={Boolean(attachedPage)}
      contextCurrent={pageContextCurrent}
      onAttachPage={() => setReferences(current => attachGlobalComposerPageReference(current, pageReference))}
      onPermissionModeChange={setPermissionMode}
      permissionMode={permissionMode}
    />
  );

  return (
    <aside
      aria-label={t('chat.assistantName')}
      className={`global-ask-composer-shell ${expanded ? 'expanded' : 'collapsed'}`}
    >
      {expanded ? (
        <div className="global-ask-composer-card">
          <header className="global-ask-composer-header">
            <button className="global-ask-composer-brand" onClick={onOpenAskXuanwu} type="button">
              <span className="global-ask-composer-mark"><MessageCircleMore size={15} /></span>
              <span>
                <strong>{t('nav.askXuanwu')}</strong>
                {prompt.trim() && <small>{t('chat.draftRetained')}</small>}
              </span>
            </button>
            <button
              aria-label={t('chat.collapseInput')}
              className="global-ask-composer-toggle"
              onClick={() => setExpanded(false)}
              type="button"
            >
              <Minimize2 size={15} />
            </button>
          </header>
          <Suspense fallback={null}>
          <SessionComposer
            interruptState={null}
            models={[]}
            modelsError=""
            modelsLoading={false}
            onAttachReference={reference => setReferences(current => addGlobalComposerReference(current, reference))}
            onChange={setPrompt}
            onRemoveReference={key => setReferences(current => removeGlobalComposerReference(current, key))}
            onSettingChange={() => {}}
            onStop={() => {}}
            onSubmit={handleSubmit}
            placeholder={t('chat.globalPlaceholder')}
            referenceDetails={referenceDetails}
            requirePrompt
            running={false}
            runtimeControls={runtimeControls}
            selectedId="global-xuanwu-composer"
            sending={sending}
            settings={GLOBAL_COMPOSER_SETTINGS}
            suggestions={suggestions}
            value={prompt}
          />
          </Suspense>
        </div>
      ) : (
        <button
          aria-expanded="false"
          aria-label={t('chat.expandInput')}
          className="global-ask-composer-launcher"
          onClick={() => setExpanded(true)}
          type="button"
        >
          <span className="global-ask-composer-mark"><MessageCircleMore size={15} /></span>
          <span className="global-ask-composer-launcher-copy">
            <strong>{t('nav.askXuanwu')}</strong>
            {prompt.trim() && <small>{t('chat.draftRetained')}</small>}
          </span>
          <ChevronUp aria-hidden="true" size={15} />
        </button>
      )}
    </aside>
  );
}

function GlobalComposerControls({
  attached,
  contextCurrent,
  onAttachPage,
  onPermissionModeChange,
  permissionMode,
}) {
  const { t } = useI18n();
  const selected = GLOBAL_COMPOSER_PERMISSION_MODES.find(mode => mode.value === permissionMode)
    || GLOBAL_COMPOSER_PERMISSION_MODES[0];
  return (
    <>
      <button
        className={`global-composer-context-control ${attached && contextCurrent ? 'attached' : ''}`}
        onClick={onAttachPage}
        title={attached && !contextCurrent ? t('chat.updatePage') : t('chat.attachPage')}
        type="button"
      >
        <Paperclip size={13} />
        <span>{attached && contextCurrent ? t('chat.pageAttached') : attached ? t('chat.updatePage') : t('chat.attachPage')}</span>
      </button>
      <label className="session-composer-select permission" title={t('chat.permissions')}>
        <ShieldCheck size={14} />
        <span className="session-composer-select-value">{t(selected.value === 'read_only' ? 'chat.context.readOnly' : 'chat.context.controlled')}</span>
        <select
          aria-label={t('chat.permissions')}
          onChange={event => onPermissionModeChange(event.target.value)}
          value={selected.value}
        >
          {GLOBAL_COMPOSER_PERMISSION_MODES.map(mode => (
            <option key={mode.value} value={mode.value}>{t(mode.value === 'read_only' ? 'chat.context.readOnly' : 'chat.context.controlled')}</option>
          ))}
        </select>
        <ChevronDown className="session-composer-chevron" size={13} />
      </label>
    </>
  );
}
