import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AttentionCard, ApprovalDetail } from './AttentionSection.jsx';

const soul_change = { reason: '记住新偏好', before: '旧偏好', after: '新偏好', lines: [
  { kind: 'removed', text: '旧偏好' }, { kind: 'added', text: '新偏好' },
  { kind: 'context', text: '<script>不执行</script>' },
] };
for (const mode of ['card', 'approval']) test(`Soul ${mode} shows reason and literal added/deleted lines`, () => {
  const html = renderToStaticMarkup(mode === 'card'
    ? <AttentionCard item={{ id: 'a', type: 'approval_required', details: { soul_change }, links: {} }} />
    : <ApprovalDetail approval={{ detail: { decisions: [{ ref: 'pi_action:a', kind: 'pi_action', action_type: 'soul.update', status: 'pending', soul_change }] } }} />);
  for (const text of ['记住新偏好', '− 旧偏好', '+ 新偏好', '&lt;script&gt;']) expect(html).toContain(text);
  expect(html).not.toContain('<script>');
  if (mode === 'approval') for (const text of ['批准一次', '拒绝']) expect(html).toContain(text);
});
