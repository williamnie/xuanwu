import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { assistantApi } from '../api/assistant.js';
import { eventsApi } from '../api/events.js';
import { projectsApi } from '../api/projects.js';

let React, act, createRoot, usePiChatState;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  ({ usePiChatState } = await import('./piChatState.js'));
});

afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

test('opening chat and regaining focus share the initial list, reconnect reads new conversations', async () => {
  const originalList = assistantApi.getPiConversations;
  const originalSupervisor = assistantApi.getPiSupervisor;
  const originalProjects = projectsApi.getProjects;
  const originalSubscribe = eventsApi.subscribeToEvents;
  let calls = 0;
  let disconnect, connect;
  assistantApi.getPiConversations = async () => [{ id: 'chat', title: 'version ' + ++calls }];
  assistantApi.getPiSupervisor = async () => ({});
  projectsApi.getProjects = async () => [];
  eventsApi.subscribeToEvents = (_event, error, open) => {
    disconnect = error;
    connect = open;
    open();
    return () => {};
  };
  function ChatList() {
    const state = usePiChatState();
    return <span>{state.conversations[0]?.title}</span>;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ChatList />));
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'));
      document.dispatchEvent(new window.Event('visibilitychange'));
    });
    expect(host.textContent).toBe('version 1');
    await act(async () => { disconnect(); disconnect(); });
    expect(calls).toBe(1);
    await act(async () => { connect(); });
    expect(host.textContent).toBe('version 2');
  } finally {
    await act(async () => root.unmount());
    assistantApi.getPiConversations = originalList;
    assistantApi.getPiSupervisor = originalSupervisor;
    projectsApi.getProjects = originalProjects;
    eventsApi.subscribeToEvents = originalSubscribe;
  }
});
