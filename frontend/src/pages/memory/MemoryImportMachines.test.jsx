import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryImportView } from './MemoryImportPanel.jsx';

test('candidate headers show local and node names, including blocked candidates and scan failures', () => {
  const candidate = { id: 1, origin: 'codex', content: '偏好', suggested_kind: 'workflow', file: '/memory.md' };
  const html = renderToStaticMarkup(<MemoryImportView state={{ loading: false, candidates: [candidate, { ...candidate, id: 2, machine: 'node_1', machine_name: '工作站' }],
    blocked: [{ ...candidate, id: 3, machine: 'node_2', machine_name: '测试机', block_reason: '秘密' }],
    machines: [{ machine: 'node_3', machine_name: '旧节点', count: 0, errors: ['需升级节点后才能扫描记忆'] }], serverLocal: true }} />);
  for (const text of ['本机', '工作站', '测试机', '旧节点', '需升级节点后才能扫描记忆']) expect(html).toContain(text);
});
