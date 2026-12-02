import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesktopNoticesView } from './DesktopNoticesPanel.jsx';

const target = (id, extra) => ({ id, name: id, online: true, enabled: false, supported: true, reason: '', ...extra });

test('each computer can be tried and switched; unsupported ones say why', () => {
  const html = renderToStaticMarkup(<DesktopNoticesView targets={[
    target('local', { name: 'mini', enabled: true }), target('node_a', { name: '书房' }),
    target('node_b', { name: '旧机器', supported: false, reason: 'outdated' }),
  ]} />);
  for (const text of ['mini', '书房', '旧机器', '升级']) expect(html).toContain(text);
  expect(html.match(/试发一条/g)).toHaveLength(2);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html.match(/disabled=""/g)).toHaveLength(1);
});

test('a computer that went offline while enabled can still be switched off', () => {
  const html = renderToStaticMarkup(<DesktopNoticesView targets={[target('node_a', { enabled: true, supported: false, reason: 'offline' })]} />);
  expect(html).not.toContain('disabled=""');
});
