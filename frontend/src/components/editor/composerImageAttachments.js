const ATTACHMENT_IMAGE_PATTERN = /!\[((?:\\.|[^\]\n])*)\]\((attachment:\/\/[A-Za-z0-9_-]+)(?:\s+["'][^"']*["'])?\)/g;

export function splitComposerImageAttachments(markdown = '') {
  const attachments = [];
  const source = String(markdown);
  let text = '';
  let offset = 0;
  for (const match of source.matchAll(ATTACHMENT_IMAGE_PATTERN)) {
    const [, alt, src] = match;
    attachments.push({ alt: normalizeImageAlt(alt), src });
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
  return {
    alt: normalizeImageAlt(upload?.original_name || fallbackFile?.name || 'uploaded image'),
    src: `attachment://${id}`,
  };
}

function composerImageMarkdown(attachment) {
  const src = String(attachment?.src || '').trim();
  if (!src.startsWith('attachment://')) return '';
  return `![${escapeImageAlt(attachment?.alt || 'uploaded image')}](${src})`;
}

function escapeImageAlt(value) {
  return normalizeImageAlt(value).replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

function normalizeImageAlt(value) {
  return String(value || 'uploaded image').replace(/\\([\\\]])/g, '$1').replace(/\s+/g, ' ').trim() || 'uploaded image';
}
