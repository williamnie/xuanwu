import { useEffect, useState } from 'react';
import { FileText, ImageOff, LoaderCircle, X } from 'lucide-react';
import { authHeader } from '../../api/authToken.js';
import { resolveAttachmentSrc } from './attachments';
import './PromptEditorComposerImages.css';
import { tx } from '../../i18n/tx.js';

export default function PromptEditorComposerImages({ attachments = [], onRemove }) {
  if (!attachments.length) return null;

  return (
    <div className="prompt-image-attachment-area" aria-label={tx('s.components.editor.PromptEditorComposerImages.1')}>
      {attachments.map((attachment, index) => (
        <div className={`prompt-image-attachment-card ${attachment.kind === 'file' ? 'file' : ''}`.trim()} key={`${attachment.src}-${index}`}>
          {attachment.kind === 'file' ? <FilePreview name={attachment.alt} /> : <AttachmentPreview attachment={attachment} />}
          <div className="prompt-image-attachment-name" title={attachment.alt}>
            {attachment.alt || 'uploaded image'}
          </div>
          <button
            type="button"
            className="prompt-image-attachment-remove"
            aria-label={tx('s.components.editor.PromptEditorComposerImages.4', { value: attachment.kind === 'file' ? tx('s.components.editor.PromptEditorComposerImages.2') : tx('s.components.editor.PromptEditorComposerImages.3'), value2: attachment.alt || index + 1 })}
            onClick={() => onRemove?.(index)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** 文件没有预览：图标 + 扩展名，名字沿用底部名条。 */
function FilePreview({ name = '' }) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).slice(0, 5) : 'file';
  return (
    <div className="prompt-image-attachment-state file">
      <FileText size={16} />
      <span className="ds-mono-label">{ext}</span>
    </div>
  );
}

function AttachmentPreview({ attachment }) {
  const { error, previewSrc } = useAuthenticatedPreview(attachment.src);
  if (error) {
    return <div className="prompt-image-attachment-state error" title={error}><ImageOff size={16} /><span>{tx('s.components.editor.PromptEditorComposerImages.5')}</span></div>;
  }
  if (!previewSrc) {
    return <div className="prompt-image-attachment-state loading"><LoaderCircle className="animate-spin" size={14} /><span>{tx('s.components.editor.PromptEditorComposerImages.6')}</span></div>;
  }
  return <img src={previewSrc} alt="" />;
}

function useAuthenticatedPreview(source) {
  const resolved = resolveAttachmentSrc(source);
  const [state, setState] = useState(() => ({ error: '', previewSrc: isProtectedPreview(resolved) ? '' : resolved }));

  useEffect(() => {
    if (!isProtectedPreview(resolved)) {
      setState({ error: '', previewSrc: resolved });
      return undefined;
    }
    const controller = new AbortController();
    let objectURL = '';
    setState({ error: '', previewSrc: '' });
    fetch(resolved, { headers: authHeader(), signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(tx('s.components.editor.PromptEditorComposerImages.7', { status: response.status }));
        return response.blob();
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectURL = URL.createObjectURL(blob);
        setState({ error: '', previewSrc: objectURL });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ error: error.message || tx('s.components.editor.PromptEditorComposerImages.8'), previewSrc: '' });
      });
    return () => {
      controller.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [resolved]);

  return state;
}

function isProtectedPreview(src) {
  return String(src || '').startsWith('/api/');
}
