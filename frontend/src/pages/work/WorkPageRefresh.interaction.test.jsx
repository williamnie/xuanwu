import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test';

let React, act, createRoot, I18nProvider, WorkBoard, workApi, eventsApi, store;
let root, host, tick, event, records, calls, stubs, originalStore;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  ({ I18nProvider } = await import('../../i18n/I18nProvider.jsx'));
  WorkBoard = (await import('../WorkBoard.jsx')).default;
  ({ workApi } = await import('../../api/work.js'));
  ({ eventsApi } = await import('../../api/events.js'));
  ({ useDataStore: store } = await import('../../store/dataStore.js'));
});
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  calls = [];
  records = Array.from({ length: 110 }, (_, i) => ({
    id: `xw:work:issues:${110 - i}`, title: `任务-${110 - i}`, status: 'todo',
    updated_at: '2026-11-10T00:00:00Z', owner: { project_id: 'demo' },
  }));
  originalStore = store.getState();
  store.setState({ refreshNodes: async () => {}, refreshData: async slices => { calls.push({ type: 'summary', slices }); } });
  stubs = [
    spyOn(window, 'setInterval').mockImplementation((fn, delay) => { if (delay === 10_000) tick = fn; return delay; }),
    spyOn(window, 'clearInterval').mockImplementation(() => {}),
    spyOn(eventsApi, 'subscribeToEvents').mockImplementation(fn => { event = fn; return () => {}; }),
    spyOn(workApi, 'getWorks').mockImplementation(async filters => { calls.push({ type: 'list', ...filters }); return listPage(filters); }),
    spyOn(workApi, 'getWorkBoard').mockImplementation(async filters => {
      calls.push({ type: 'board', ...filters });
      return { page_size: 20, lanes: Object.fromEntries(filters.statuses.map(status => [
        status, { ...listPage({ pageSize: 20, statuses: [status] }), next_cursor: '' },
      ])) };
    }),
  ];
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const stub of stubs) stub.mockRestore();
  store.setState(originalStore, true);
  host.remove();
});
afterAll(async () => { delete globalThis.IS_REACT_ACT_ENVIRONMENT; await GlobalRegistrator.unregister(); });

function listPage({ pageSize, cursor = '', page = 1, statuses }) {
  const start = cursor ? Number(cursor) : (page - 1) * pageSize;
  const rows = statuses?.length ? records.filter(work => statuses.includes(work.status)) : records;
  return { items: rows.slice(start, start + pageSize), total: rows.length, page, page_size: pageSize,
    has_more: start + pageSize < rows.length, next_cursor: start + pageSize < rows.length ? String(start + pageSize) : '' };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function update(operation, ms = 15) {
  await act(async () => { operation(); });
  await act(async () => { await sleep(ms); });
}
const refreshButton = () => host.querySelector('.work-action-icon');
const isSpinning = () => Boolean(refreshButton()?.querySelector('svg.is-spinning'));

for (const view of ['list', 'board']) test(`${view} refresh reads one head after three loaded pages and keeps the end cursor`, async () => {
  localStorage.setItem('xuanwu-task-view', view);
  await update(() => root.render(<I18nProvider><WorkBoard filterProject="demo" navigateTo={() => {}} /></I18nProvider>));
  const moreButton = () => host.querySelector(view === 'list' ? '.task-list-load-more' : '.work-column-load-more');
  const items = () => host.querySelectorAll(view === 'list' ? '.task-list-row' : '.work-card');
  const size = view === 'list' ? 30 : 20;
  await update(() => moreButton().click());
  await update(() => moreButton().click());
  expect(items().length).toBe(3 * size);
  const scroller = host.querySelector(view === 'list' ? '.work-list-scroll' : '.work-column-stack');
  scroller.scrollTop = 150;
  records[0] = { ...records[0], title: '已更新的任务' };
  calls.length = 0;
  await update(() => tick());
  expect(calls.filter(call => call.type !== 'summary')).toHaveLength(1);
  expect(calls.some(call => call.type === 'summary')).toBe(true);
  expect(host.textContent).toContain('已更新的任务');
  expect(items().length).toBe(3 * size);
  expect(scroller.scrollTop).toBe(150);
  expect(isSpinning()).toBe(true);
  await update(() => {}, 580);
  expect(isSpinning()).toBe(false);
  await update(() => refreshButton().click());
  expect(isSpinning()).toBe(true);
  await update(() => {}, 580);
  calls.length = 0;
  await update(() => event({ type: 'issue.updated' }), 520);
  await update(() => {});
  expect(isSpinning()).toBe(true);
  expect(calls.filter(call => call.type !== 'summary')).toHaveLength(1);
  await update(() => moreButton().click());
  expect(calls.at(-1)?.cursor).toBe(String(3 * size));
});

test('a refresh waits for in-flight pagination and resumes foreground polling without losing rows', async () => {
  // 默认是看板（2026-12-07），这条用例验的是列表分页。
  localStorage.setItem('xuanwu-task-view', 'list');
  await update(() => root.render(<I18nProvider><WorkBoard filterProject="demo" navigateTo={() => {}} /></I18nProvider>));
  let release;
  let active = 0;
  let maxActive = 0;
  workApi.getWorks.mockImplementation(async filters => {
    calls.push({ type: 'list', ...filters });
    maxActive = Math.max(maxActive, ++active);
    try {
      if (filters.cursor) await new Promise(resolve => { release = resolve; });
      return listPage(filters);
    } finally { active--; }
  });
  calls.length = 0;
  await update(() => host.querySelector('.task-list-load-more').click());
  await update(() => tick());
  expect(calls.filter(call => call.type === 'list')).toHaveLength(1);
  await update(() => release());
  expect(maxActive).toBe(1);
  expect(calls.filter(call => call.type === 'list')).toHaveLength(2);
  expect(host.querySelectorAll('.task-list-row')).toHaveLength(60);

  try {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    calls.length = 0;
    await update(() => { tick(); event({ type: 'issue.updated' }); }, 520);
    expect(calls).toHaveLength(0);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await update(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(calls.filter(call => call.type === 'list')).toHaveLength(1);
    expect(host.querySelectorAll('.task-list-row')).toHaveLength(60);
  } finally { delete document.hidden; }
});
