import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { beforeAll, afterAll, afterEach, expect, test } from 'bun:test';
import { runsApi } from '../../api/runs.js';
let React, act, createRoot, Component, host, root;
const original = runsApi.getRunTranscript;
const originalDetail = runsApi.getRunTurnDetail;
beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react'); ({ act } = React); ({ createRoot } = await import('react-dom/client'));
  Component = (await import('./RunCompletedTranscript.jsx')).default;
});
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); runsApi.getRunTranscript = original; runsApi.getRunTurnDetail = originalDetail; });
afterAll(() => { delete globalThis.IS_REACT_ACT_ENVIRONMENT; GlobalRegistrator.unregister(); });
const message = id => ({ id, provider_turn_id: id, type: 'agentMessage', text: `本轮摘要 ${id}`, turn_summary: { turn_id: id, available: true } });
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
test('full process is fetched only on expansion; offline reason leaves summary visible', async () => {
  runsApi.getRunTranscript = async () => ({ summary_mode: true, data: [message('one')] });
  let calls = 0;
  runsApi.getRunTurnDetail = async () => { calls++; return { available: false, message: '完整过程在 开发机 上，现在读不到：节点离线' }; };
  await mount(); expect(calls).toBe(0);
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === '看完整过程');
  expect(button).toBeDefined();
  await act(async () => button.click());
  expect(calls).toBe(1); expect(host.textContent).toContain('节点离线'); expect(host.textContent).toContain('本轮摘要 one');
});

test('native messages and command/file items render after expansion', async () => {
  runsApi.getRunTranscript = async () => ({ summary_mode: true, data: [message('one')] });
  runsApi.getRunTurnDetail = async () => ({ available: true, items: [
    { id: 'm', type: 'agentMessage', text: '完整原生回复' },
    { id: 'c', type: 'commandExecution', command: 'bun test', aggregatedOutput: '完整命令输出', exitCode: 0 },
    { id: 'f', type: 'fileChange', changes: [{ path: 'a.ts', kind: 'update', diff: '+new' }] },
  ] });
  await mount();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '看完整过程').click());
  expect(host.textContent).toContain('完整原生回复');
  expect(host.textContent).toContain('本轮摘要 one');
  expect(host.textContent).toContain('收起过程');
});
