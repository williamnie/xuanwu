import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import '../../components/editor/PromptEditor.css';

const plugins = [remarkGfm];
const safeUrl = value => /^(https?:\/\/|mailto:)/i.test(value) ? value : '';
const renderers = {
  img: ({ alt }) => <span>{alt || '图片'}</span>,
  a: ({ href, children }) => href ? <a href={href} rel="noopener noreferrer" target="_blank">{children}</a> : <span>{children}</span>,
};
export default function ExternalSessionMarkdown({ text = '' }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 12000;
  return <div className="external-session-markdown">
    <div className="markdown-preview session-markdown"><ReactMarkdown remarkPlugins={plugins} urlTransform={safeUrl} components={renderers}>{long && !expanded ? `${text.slice(0, 1800)}…` : text}</ReactMarkdown></div>
    {long ? <button className="btn btn-secondary" type="button" onClick={() => setExpanded(value => !value)}>{expanded ? '收起全文' : '展开全文'}</button> : null}
  </div>;
}
