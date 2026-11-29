import { useState } from 'react';
import { FileText, LoaderCircle } from 'lucide-react';
import { fetchBlob } from '../../api/base.js';
import { message } from '../../store/toastStore';

/** 对话里的文件附件（`[名字](attachment://id)`）：点一下带登录头下载，不在页面里打开。 */
export default function MarkdownAttachmentFile({ href, children }) {
  const [loading, setLoading] = useState(false);
  const name = textOf(children) || '附件';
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
      message.error(`下载失败：${error.message || '网络异常'}`);
    } finally {
      setLoading(false);
    }
  }
  return (
    <a className="markdown-attachment-file" href={href} onClick={download} title={`下载 ${name}`}>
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
