import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { useRefreshFeedback, useVisibleListRefresh } from './useVisibleListRefresh.js';

let React, act, createRoot;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
});
afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

test('polls on a ten-second cadence only while the page is visible and enabled', async () => {
  const timers = new Map();
  const interval = window.setInterval;
  const clear = window.clearInterval;
  const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  let calls = 0, next = 0;
  function Page({ enabled }) {
    useVisibleListRefresh(() => { calls++; }, enabled);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    window.setInterval = (fn, ms) => { timers.set(++next, { fn, ms }); return next; };
    window.clearInterval = id => timers.delete(id);
    const visibility = value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new window.Event('visibilitychange'));
    };
    visibility(false);
    await act(async () => root.render(<Page enabled />));
    const [poll] = timers.values();
    expect(poll.ms).toBe(10000);
    expect(calls).toBe(0);
    poll.fn();
    visibility(true);
    expect(timers.size).toBe(0);
    poll.fn();
    expect(calls).toBe(1);
    visibility(false);
    expect(calls).toBe(2);
    expect(timers.size).toBe(1);
    await act(async () => root.render(<Page enabled={false} />));
    expect(timers.size).toBe(0);
  } finally {
    await act(async () => root.unmount());
    window.setInterval = interval;
    window.clearInterval = clear;
    if (hidden) Object.defineProperty(document, 'hidden', hidden);
    else delete document.hidden;
  }
});

test('a quick refresh stays visible, and overlapping reads cannot stop the spinner early', async () => {
  let begin;
  function Button() {
    const { spinning, beginRefresh } = useRefreshFeedback();
    begin = beginRefresh;
    return <button aria-busy={spinning} />;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  const busy = () => host.querySelector('button').getAttribute('aria-busy');
  try {
    await act(async () => root.render(<Button />));
    await act(async () => { begin()(); });
    expect(busy()).toBe('true');
    let finish;
    await act(async () => {
      finish = begin();
      begin()();
      await new Promise(resolve => setTimeout(resolve, 600));
    });
    expect(busy()).toBe('true');
    await act(async () => finish());
    expect(busy()).toBe('false');
  } finally {
    await act(async () => root.unmount());
  }
});
