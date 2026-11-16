import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

test('digest card displays the full digest and generation time', async () => {
  const { MemoryDigestContent } = await import('./MemoryDigestCard.jsx');
  const html = renderToStaticMarkup(<MemoryDigestContent digest={{ content: '关于你\n短句\n最近在忙\n玄武\n常找你的人\n小王\n你定的规矩\n先测试', generated_at: '2026-11-16T12:00:00Z' }} />);
  expect(html).toContain('这是玄武每回合都看的');
  expect(html).toContain('先测试');
  expect(html).toContain('2026-11-16T12:00:00Z');
});
