import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createComposerImageAttachment,
  serializeComposerPrompt,
  splitComposerImageAttachments,
} from './composerImageAttachments.js';

test('composer extracts uploaded attachment images out of editable text', () => {
  const prompt = [
    '![first.png](attachment://upload_first)',
    '',
    '请分析这张图',
    '',
    '![second.png](attachment://upload_second)',
  ].join('\n');

  const result = splitComposerImageAttachments(prompt);

  assert.deepEqual(result.attachments, [
    { alt: 'first.png', src: 'attachment://upload_first', kind: 'image' },
    { alt: 'second.png', src: 'attachment://upload_second', kind: 'image' },
  ]);
  assert.equal(result.text, '请分析这张图');
});

test('composer serializes image attachments above the prompt body', () => {
  const serialized = serializeComposerPrompt([
    { alt: 'first.png', src: 'attachment://upload_first' },
    { alt: 'second.png', src: 'attachment://upload_second' },
  ], '继续保留文字');

  assert.equal(
    serialized,
    [
      '![first.png](attachment://upload_first)',
      '',
      '![second.png](attachment://upload_second)',
      '',
      '继续保留文字',
    ].join('\n'),
  );
});

test('composer keeps non-attachment markdown images in editable text', () => {
  const prompt = '![remote](https://example.com/a.png)\n\nhello';
  const result = splitComposerImageAttachments(prompt);

  assert.deepEqual(result.attachments, []);
  assert.equal(result.text, prompt);
});

test('composer image attachment metadata prefers uploaded original name', () => {
  assert.deepEqual(
    createComposerImageAttachment({ id: 'upload_123', original_name: '截图 1.png' }, { name: 'paste.png' }),
    { alt: '截图 1.png', src: 'attachment://upload_123', kind: 'image' },
  );
  assert.equal(createComposerImageAttachment({ id: 'upload_9', original_name: 'error.log', mime_type: 'text/plain' }).kind, 'file');
  assert.equal(createComposerImageAttachment({}, { name: 'paste.png' }), null);
});

test('composer round trips editable Markdown without moving the caret through a content reset', () => {
  const body = '  编辑中  \n\n\n## 来源\n\n- 消息 ';
  const image = { alt: '截图', src: 'attachment://upload_1', kind: 'image' };
  const file = { alt: 'error.log', src: 'attachment://upload_2', kind: 'file' };
  for (const attachments of [[], [image], [image, image], [image, file]]) {
    assert.deepEqual(splitComposerImageAttachments(serializeComposerPrompt(attachments, body)), {
      attachments,
      text: body,
    });
  }
});

test('composer keeps file attachments as plain links, not images', () => {
  const file = { alt: 'spec [v2].pdf', src: 'attachment://upload_pdf', kind: 'file' };
  const serialized = serializeComposerPrompt([file], '看看这份');
  assert.equal(serialized, '[spec [v2\\].pdf](attachment://upload_pdf)\n\n看看这份');
  assert.deepEqual(splitComposerImageAttachments(serialized), { attachments: [{ ...file, alt: 'spec [v2].pdf' }], text: '看看这份' });
  const ordinary = '[文档](https://example.com/a)\n\nhello';
  assert.deepEqual(splitComposerImageAttachments(ordinary), { attachments: [], text: ordinary });
});
