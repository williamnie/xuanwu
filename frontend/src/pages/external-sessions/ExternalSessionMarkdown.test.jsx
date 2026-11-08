import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import ExternalSessionMarkdown from './ExternalSessionMarkdown.jsx';
test('external transcript supports GFM while images, raw HTML and unsafe links cannot execute or load', () => {
  const html = renderToStaticMarkup(<ExternalSessionMarkdown text={'## 结论\n\n- [x] 完成\n\n| 检查 | 结果 |\n| --- | --- |\n| 测试 | 通过 |\n\n```ts\nconst x = 1;\n```\n\n`inline` [docs](https://example.test) [bad](javascript:alert(1))\n\n![图片说明](https://example.test/pixel.png)\n\n<script>alert(1)</script>'} />);
  for (const element of ['<h2>', '<table>', '<pre>', '<code', 'type="checkbox"', 'rel="noopener noreferrer"']) expect(html).toContain(element);
  expect(html).toContain('图片说明'); expect(html).not.toContain('<img'); expect(html).not.toContain('<script>'); expect(html).not.toContain('href="javascript:');
});
test('very long replies are collapsed with an explicit expand control', () => {
  const html=renderToStaticMarkup(<ExternalSessionMarkdown text={'开头。'.repeat(5000)+'最后一行'} />);
  expect(html).toContain('展开全文'); expect(html).not.toContain('最后一行');
});
