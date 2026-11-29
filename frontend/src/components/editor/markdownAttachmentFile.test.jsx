import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

import MarkdownPreview from './MarkdownPreview.jsx';
import { isAttachmentFileHref } from './attachments.js';

test('对话里的文件附件链接渲染成下载 chip，图片和普通链接不变', () => {
  const html = renderToStaticMarkup(
    <MarkdownPreview text={'![图](attachment://upload_img)\n\n[error.log](attachment://upload_log)\n\n[官网](https://example.com)'} />,
  );
  assert.match(html, /<img src="\/api\/uploads\/upload_img\/content"/);
  assert.match(html, /class="markdown-attachment-file" href="\/api\/uploads\/upload_log\/content"[^>]*title="下载 error.log"/);
  assert.match(html, /<a href="https:\/\/example.com">官网<\/a>/);
  assert.equal(isAttachmentFileHref('/api/uploads/upload_x/content'), true);
  assert.equal(isAttachmentFileHref('/api/uploads/../content'), false);
});
