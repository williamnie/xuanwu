// 图片 `![名字](attachment://id)`，文件 `[名字](attachment://id)`（2026-11-28 对话附件）。
const ATTACHMENT_PATTERN = /(!?)\[((?:\\.|[^\]\n])*)\]\((attachment:\/\/[A-Za-z0-9_-]+)(?:\s+["'][^"']*["'])?\)/g;
/** 一句话最多带几个附件（图片和文件合计），与 hub 一致。 */
export const MAX_COMPOSER_ATTACHMENTS = 10;

export function splitComposerImageAttachments(markdown = '') {
  const attachments = [];
  const source = String(markdown);
  let text = '';
  let offset = 0;
  for (const match of source.matchAll(ATTACHMENT_PATTERN)) {
    const [, bang, alt, src] = match;
    attachments.push({ alt: normalizeImageAlt(alt), src, kind: bang ? 'image' : 'file' });
    text += source.slice(offset, match.index);
    offset = match.index + match[0].length;
    // 只移除附件段落自带的分隔符，保留编辑器正文中的空白。
    if (source.startsWith('\n\n', offset)) offset += 2;
    else if (offset === source.length && text.endsWith('\n\n')) text = text.slice(0, -2);
  }
  return { attachments, text: text + source.slice(offset) };
}

export function serializeComposerPrompt(attachments = [], text = '') {
  const imageMarkdown = attachments.map(composerImageMarkdown).filter(Boolean).join('\n\n');
  const body = String(text || '');
  if (imageMarkdown && body) return `${imageMarkdown}\n\n${body}`;
  return imageMarkdown || body;
}

export function createComposerImageAttachment(upload, fallbackFile) {
  const id = String(upload?.id || '').trim();
  if (!id) return null;
  const mime = String(upload?.mime_type || fallbackFile?.type || '');
  return {
    alt: normalizeImageAlt(upload?.original_name || fallbackFile?.name || 'uploaded image'),
    src: `attachment://${id}`,
    // 只有明确是非图片的才当文件；老的图片上传接口不一定带 mime_type。
    kind: mime && !mime.startsWith('image/') ? 'file' : 'image',
  };
}

function composerImageMarkdown(attachment) {
  const src = String(attachment?.src || '').trim();
  if (!src.startsWith('attachment://')) return '';
  const label = escapeImageAlt(attachment?.alt || 'uploaded image');
  return attachment?.kind === 'file' ? `[${label}](${src})` : `![${label}](${src})`;
}

function escapeImageAlt(value) {
  return normalizeImageAlt(value).replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

function normalizeImageAlt(value) {
  return String(value || 'uploaded image').replace(/\\([\\\]])/g, '$1').replace(/\s+/g, ' ').trim() || 'uploaded image';
}
