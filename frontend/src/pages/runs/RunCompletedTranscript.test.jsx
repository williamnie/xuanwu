import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

test('completed transcript renders all summary fields without a native-session dependency or detail action', async () => {
  const { CompletedTurnList } = await import('./RunCompletedTranscript.jsx');
  const html = renderToStaticMarkup(<CompletedTurnList provider="codex" data={[
    { id: 'summary', provider_turn_id: 'one', text: '你说的：修复\n\n最后回复：完成\n\n跑了哪些命令：bun test\n\n改了哪些文件：a.ts +2 −1', type: 'agentMessage', turn_summary: { available: false } },
  ]} />);
  for (const text of ['你说的', '最后回复', 'bun test', 'a.ts']) expect(html).toContain(text);
  expect(html).not.toContain('看完整过程');
});
