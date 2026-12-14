import { expect, test } from 'bun:test';
import { createExternalSessionController, sessionMessageLabel } from './externalSessionController.js';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const session = extra => ({ id: 'codex:test', agent: 'codex', turns: [], messages: [], continuation: { can_reply: true }, ...extra });
const receipt = (status, extra) => ({ message_id: 'message-1', client_message_id: 'web-test-1', status, ...extra });
function fixture(options = {}) {
  let snapshot = session(), reads = 0, serial = 0, reply = deferred();
  const sent = [], timers = new Map(), drafts = options.drafts || new Map();
  const api = { get: async () => { reads++; if (snapshot instanceof Error) throw snapshot; return snapshot; }, send: async (id, body, config) => { sent.push({ id, ...body, signal: config.signal }); return reply.promise; } };
  const controller = createExternalSessionController({ id: 'codex:test', api, onChange() {}, createId: () => `web-test-${++serial}`, drafts,
    setTimer: (fn, delay) => { const id = Symbol(); timers.set(id, { fn, delay }); return id; }, clearTimer: id => timers.delete(id), ...options });
  return { controller, sent, timers, drafts, reads: () => reads, snapshot: next => { snapshot = next; }, reply: () => reply, newReply: () => { reply = deferred(); return reply; } };
}
test('optimistic insert, duplicate submit prevention, stable network retry and queued receipt', async () => {
  const f = fixture(); await f.controller.refresh(); f.controller.draft('继续做');
  const first = f.controller.send('继续做');
  expect(f.controller.getState()).toMatchObject({ sending: true, draft: '继续做', local: [{ text: '继续做', client_message_id: 'web-test-1' }] });
  await f.controller.send('继续做'); expect(f.sent).toHaveLength(1);
  f.reply().reject(new TypeError('Failed to fetch')); await first;
  expect(f.controller.getState().local[0].error).toBe('连不上玄武，请检查网络后重试');
  const next = f.newReply(), retry = f.controller.send('继续做', 'web-test-1');
  expect(f.sent.map(item => item.client_message_id)).toEqual(['web-test-1', 'web-test-1']);
  next.resolve(receipt('sending', { reason: '电脑上正在运行，结束后自动发送' })); await retry;
  expect(f.controller.getState().local).toHaveLength(1);
  expect(sessionMessageLabel(f.controller.getState().local[0].receipt)).toBe('等电脑空闲');
  expect(f.controller.getState().draft).toBe(''); f.controller.dispose();
});
test('snapshot receipt wins a lost POST, then native turn replaces the optimistic item once', async () => {
  const f = fixture(); await f.controller.refresh(); f.controller.draft('只发一次');
  const pending = f.controller.send('只发一次');
  f.snapshot(session({ continuation: { can_reply: false }, messages: [receipt('waiting_approval', { reason: '请在电脑确认' })] }));
  await f.controller.refresh();
  f.reply().reject(new Error('迟到的 HTTP 错误')); await pending;
  expect(f.controller.getState().local[0]).toMatchObject({ error: '', receipt: { status: 'waiting_approval' } });
  expect(f.controller.getState().draft).toBe('');
  f.snapshot(session({ messages: [receipt('completed')], turns: [{ seq: 1, message_id: 'message-1', user: '只发一次', assistant: '**已完成**' }] }));
  await f.controller.refresh(); expect(f.controller.getState().local).toEqual([]);
  expect(f.controller.getState().session.turns).toHaveLength(1); f.controller.dispose();
});
test('a late POST acknowledgment cannot regress a polled running receipt', async () => {
  const f = fixture(); await f.controller.refresh(); const pending = f.controller.send('hello');
  const running = session({ messages: [receipt('running')] }); f.snapshot(running); await f.controller.refresh();
  f.reply().resolve(receipt('sending')); await pending;
  expect(f.controller.getState().local[0].receipt.status).toBe('running'); f.controller.dispose();
});
test('30 second unknown result retains draft and reuses its id when retried', async () => {
  const f = fixture(); await f.controller.refresh(); f.controller.draft('不重复发');
  const pending = f.controller.send('不重复发');
  [...f.timers.values()].find(timer => timer.delay === 30000).fn(); await pending;
  expect(f.sent[0].signal.aborted).toBe(true);
  expect(f.controller.getState().local[0].error).toContain('发送结果尚未确认');
  expect(f.controller.getState().draft).toBe('不重复发');
  const reply = f.newReply(), retry = f.controller.send('不重复发', 'web-test-1');
  reply.resolve(receipt('completed')); await retry;
  expect(f.sent[1].client_message_id).toBe('web-test-1'); f.controller.dispose();
});
test('business failure re-edit is an intentional new message, unavailable capability cannot send', async () => {
  const f = fixture(); await f.controller.refresh();
  const first = f.controller.send('hello'); f.reply().resolve(receipt('failed', { reason: '等待电脑空闲超时' })); await first;
  f.controller.edit(f.controller.getState().local[0]); expect(f.controller.getState().draft).toBe('hello');
  const response = f.newReply(), next = f.controller.send('hello'); response.resolve(receipt('completed', { client_message_id: 'web-test-2' })); await next;
  expect(f.sent.map(item => item.client_message_id)).toEqual(['web-test-1', 'web-test-2']);
  f.snapshot(session({ continuation: { can_reply: false, reason: '机器离线' } })); await f.controller.refresh();
  await f.controller.send('do not send'); expect(f.sent).toHaveLength(2); f.controller.dispose();
});
test('draft survives navigation, refresh failure retains transcript, hidden/disposed pages stop polling', async () => {
  const f = fixture(); await f.controller.refresh(); f.controller.draft('保留草稿');
  const original = f.controller.getState().session; f.snapshot(new Error('offline')); await f.controller.refresh();
  expect(f.controller.getState().session).toBe(original);
  f.controller.start(); f.controller.visibility(false); expect(f.timers.size).toBe(0);
  const count = f.reads(); await f.controller.refresh(); expect(f.reads()).toBe(count);
  f.controller.dispose();
  const next = fixture({ drafts: f.drafts }); expect(next.controller.getState().draft).toBe('保留草稿'); next.controller.dispose();
});
test('desktop credential change clears the shared private draft memory', async () => {
  let identity = 'first-identity';
  const first = createExternalSessionController({ id: 'private-session', identity: () => identity, onChange() {} }); first.draft('private text'); first.dispose();
  identity = 'second-identity';
  const second = createExternalSessionController({ id: 'private-session', identity: () => identity, onChange() {} });
  expect(second.getState().draft).toBe(''); second.dispose();
});
test('state labels cover all App continuation statuses', () => {
  expect(['sending', 'delivered', 'running', 'waiting_approval', 'completed', 'failed'].map(status => sessionMessageLabel({ status }))).toEqual(['发送中', '已送达', '运行中', '待电脑授权', '完成', '失败']);
});
test('answers an agent approval with the option it offered, then rereads; a failed answer is shown', async () => {
  const answers = [];
  let fail = false;
  const f = fixture({ api: undefined });
  const approval = { id: 'claude:x:toolu_1', tool: 'Bash', detail: 'git push', options: [{ id: 'allow_once', kind: 'allow_once' }, { id: 'deny', kind: 'deny' }] };
  let reads = 0;
  const api = {
    get: async () => { reads++; return session({ messages: [receipt('waiting_approval', { approval })] }); },
    approve: async (id, body) => { if (fail) throw new Error('那条授权已经不在等了'); answers.push({ id, ...body }); },
  };
  const controller = createExternalSessionController({ id: 'codex:test', api, onChange() {}, drafts: new Map(), setTimer: () => 0, clearTimer: () => {} });
  await controller.refresh();
  const message = controller.getState().session.messages[0];
  await controller.approve(message, 'allow_once');
  expect(answers).toEqual([{ id: 'codex:test', message_id: 'message-1', approval_id: 'claude:x:toolu_1', option: 'allow_once' }]);
  await Promise.resolve();
  expect(reads).toBeGreaterThanOrEqual(2);
  fail = true;
  await controller.approve(message, 'deny');
  expect(controller.getState()).toMatchObject({ approving: '' });
  expect(controller.getState().error).toContain('那条授权已经不在等了');
  controller.dispose(); f.controller.dispose();
});
