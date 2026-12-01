import { useState } from 'react';
import { FileText, LoaderCircle } from 'lucide-react';
import { fetchBlob } from '../../api/base.js';
import { message } from '../../store/toastStore';
import { tx } from '../../i18n/tx.js';

/** 对话里的文件附件（`[名字](attachment://id)`）：点一下带登录头下载，不在页面里打开。 */
export default function MarkdownAttachmentFile({ href, children }) {
  const [loading, setLoading] = useState(false);
  const name = textOf(children) || tx('s.components.editor.MarkdownAttachmentFile.1');
  async function download(event) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      const blob = await fetchBlob(href);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) {
      message.error(tx('s.components.editor.MarkdownAttachmentFile.3', { value: error.message || tx('s.components.editor.MarkdownAttachmentFile.2') }));
    } finally {
      setLoading(false);
    }
  }
  return (
    <a className="markdown-attachment-file" href={href} onClick={download} title={tx('s.components.editor.MarkdownAttachmentFile.4', { name })}>
      {loading ? <LoaderCircle className="animate-spin" size={14} /> : <FileText size={14} />}
      <span>{name}</span>
    </a>
  );
}

function textOf(children) {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(textOf).join('');
  return children?.props?.children ? textOf(children.props.children) : '';
}
