import ReactMarkdown from 'react-markdown';
import { resolveMarkdownPreviewUrl } from './markdownPreviewUrls';
import remarkGfm from 'remark-gfm';
import { isAttachmentFileHref, resolveAttachmentSrc } from './attachments';
import { remarkPlainLocalDocSelfLinks } from './localDocLinks';
import MarkdownAttachmentFile from './MarkdownAttachmentFile';
import './PromptEditor.css';

const markdownPlugins = [remarkGfm, remarkPlainLocalDocSelfLinks];

export default function MarkdownPreview({ text = '', className = '' }) {
  return (
    <div className={`markdown-preview ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={markdownPlugins}
        urlTransform={resolveMarkdownPreviewUrl}
        components={{
          img: ({ src = '', alt = '' }) => {
            const resolved = resolveAttachmentSrc(src);
            if (!resolved) return null;
            return <img src={resolved} alt={alt} loading="lazy" />;
          },
          a: (props) => {
            const { href = '', children } = props;
            if (isAttachmentFileHref(href)) return <MarkdownAttachmentFile href={href}>{children}</MarkdownAttachmentFile>;
            const anchor = { ...props };
            delete anchor.node;
            return <a {...anchor} />;
          },
        }}
      >
        {text || ''}
      </ReactMarkdown>
    </div>
  );
}
