import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { beforeAll, afterAll, afterEach, expect, test } from 'bun:test';
import { runsApi } from '../../api/runs.js';
let React, act, createRoot, Component, host, root;
const original = runsApi.getRunTranscript;
beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react'); ({ act } = React); ({ createRoot } = await import('react-dom/client'));
  Component = (await import('./RunCompletedTranscript.jsx')).default;
});
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); runsApi.getRunTranscript = original; });
afterAll(() => { delete globalThis.IS_REACT_ACT_ENVIRONMENT; GlobalRegistrator.unregister(); });
const message = id => ({ id, provider_turn_id: id, type: 'agentMessage', text: `本轮摘要 ${id}`, turn_summary: { turn_id: id, available: false } });
async function mount() {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<Component run={{ id: 'run' }} attempt={{ id: 'attempt' }}><p>旧会话回落</p></Component>); });
}
test('completed summaries load from Run API and paginate without mounting the native reader', async () => {
  const calls = [];
  runsApi.getRunTranscript = async (id, input) => { calls.push({ id, ...input }); return input.beforeId
    ? { summary_mode: true, data: [message('older')], nextCursor: '' }
    : { summary_mode: true, data: [message('newer')], nextCursor: 'summary:cursor' }; };
  await mount();
  expect(host.textContent).toContain('本轮摘要 newer'); expect(host.textContent).not.toContain('旧会话回落');
  await act(async () => host.querySelector('button').click());
  expect(calls[1].beforeId).toBe('summary:cursor');
  expect(host.textContent.indexOf('older')).toBeLessThan(host.textContent.indexOf('newer'));
});
test('legacy Run with no turn summary mounts the existing session reader', async () => {
  runsApi.getRunTranscript = async () => ({ data: [], nextCursor: '' });
  await mount(); expect(host.textContent).toBe('旧会话回落');
});
