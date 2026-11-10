import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runsApi } from '../../api/runs.js';
import { eventsApi } from '../../api/events.js';

let React, act, createRoot, RunHistoryPicker;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  ({ default: RunHistoryPicker } = await import('./RunHistoryPicker.jsx'));
});

afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

test('clicking an execution row selects it directly and dismisses the picker', async () => {
  const current = { work_id: 'xw:work:issues:991', id: 'run-4', sequence: 4 };
  const previous = { ...current, id: 'run-3', sequence: 3 };
  const getRuns = runsApi.getRuns;
  const subscribe = eventsApi.subscribeToEvents;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const selected = [];
  try {
    runsApi.getRuns = async () => ({ items: [current, previous], total: 2 });
    eventsApi.subscribeToEvents = () => () => {};
    await act(async () => root.render(<RunHistoryPicker run={current} onSelect={id => selected.push(id)} />));
    const trigger = host.querySelector('button');
    await act(async () => trigger.click());
    const options = host.querySelectorAll('.run-history-panel button');
    expect(options).toHaveLength(2);
    expect(options[0].getAttribute('aria-current')).toBe('true');
    await act(async () => options[1].querySelector('span').click());
    expect(selected).toEqual(['run-3']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.run-history-panel')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    runsApi.getRuns = getRuns;
    eventsApi.subscribeToEvents = subscribe;
  }
});
