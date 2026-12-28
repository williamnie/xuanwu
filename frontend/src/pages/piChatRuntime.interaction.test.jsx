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

/** 打开主对话；服务器上的内容由 server 决定，emit 发的是浏览器从 /api/events 收到的那一行原文。 */
async function openMainChat(server) {
  const original = { list: assistantApi.getPiConversations, detail: assistantApi.getPiConversation, supervisor: assistantApi.getPiSupervisor, send: assistantApi.sendPiConversationMessage, projects: projectsApi.getProjects, source: globalThis.EventSource };
  let source;
  globalThis.EventSource = class { constructor() { source = this; this.readyState = 0; } close() {} };
  assistantApi.getPiConversations = async () => [{ id: 'xuanwu-mobile', title: 'main', runtime_status: server.running ? 'running' : 'idle' }];
  assistantApi.getPiSupervisor = async () => ({});
  projectsApi.getProjects = async () => [];
  assistantApi.getPiConversation = async () => {
    server.reads = (server.reads || 0) + 1;
    const transcript = [...server.transcript];
    if (server.slow) await server.slow;
    return { id: 'xuanwu-mobile', runtime_status: server.running ? 'running' : 'idle', transcript };
  };
  let state;
  function Chat() {
    state = usePiChatState();
    return <p>{state.transcript.map(item => item.text).join('|')}</p>;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  const wait = (ms = 200) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  const connect = () => act(async () => { source.readyState = 1; source.onopen(); });
  await act(async () => root.render(<Chat />));
  await connect();
  await wait();
  return {
    connect, host, wait,
    state: () => state,
    drop: () => act(async () => { source.readyState = 0; source.onerror(new window.Event('error')); }),
    emit: (line) => act(async () => { source.onmessage({ data: line.replace(/^data: /, '') }); }),
    focus: () => act(async () => { window.dispatchEvent(new window.Event('focus')); }),
    close: async () => {
      await act(async () => root.unmount());
      Object.assign(assistantApi, { getPiConversations: original.list, getPiConversation: original.detail, getPiSupervisor: original.supervisor, sendPiConversationMessage: original.send });
      projectsApi.getProjects = original.projects;
      globalThis.EventSource = original.source;
    },
  };
}

// 后端 appMessageArrivals.test.ts 核对的是同一行。
const ARRIVED = 'data: {"type":"app.feed_changed","conversationId":"xuanwu-mobile"}';
const said = { id: 'a', role: 'user', text: 'stop it' };
const asked = { id: 'app-notice:n', role: 'assistant', text: 'which one?' };

test('an idle open chat shows a message the assistant sent on its own, as soon as it is announced', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    expect(chat.host.textContent).toBe('stop it');
    server.transcript = [said, asked];
    await chat.emit('data: {"type":"app.feed_changed"}');
    await chat.emit('data: {"type":"issue.updated","issueId":1}');
    await chat.wait();
    expect(server.reads).toBe(1);
    await chat.emit(ARRIVED);
    await chat.emit(ARRIVED);
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|which one?');
    expect(server.reads).toBe(2);
    const before = chat.state().transcript;
    await chat.emit(ARRIVED);
    await chat.wait();
    expect(chat.state().transcript).toBe(before);
  } finally { await chat.close(); }
});

test('a message missed while the event stream was down appears after reconnecting', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    await chat.drop();
    server.transcript = [said, asked];
    await chat.connect();
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|which one?');
  } finally { await chat.close(); }
});

test('coming back to the page re-reads the open chat', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    server.transcript = [said, asked];
    await chat.wait(3_100);
    expect(chat.host.textContent).toBe('stop it');
    await chat.focus();
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|which one?');
  } finally { await chat.close(); }
});

test('a read that a new turn overtook does not wipe the reply being shown', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    let release;
    server.slow = new Promise(resolve => { release = resolve; });
    await chat.emit(ARRIVED);
    await chat.wait();
    await chat.emit(`data: ${JSON.stringify({ type: 'pi.conversation.event', conversationId: 'xuanwu-mobile', turnId: 't', agent_event_type: 'message_update', text: 'typing', payload: '{"assistant_event_type":"text_delta"}' })}`);
    release();
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|typing');
    expect(chat.state().sending).toBe(true);
  } finally { await chat.close(); }
});

test('words that failed to send stay on the page when a message arrives, until they get through', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    assistantApi.sendPiConversationMessage = async () => { throw new Error('offline'); };
    await act(async () => chat.state().setPrompt('my long message'));
    await act(async () => chat.state().handleSend({ preventDefault() {} }));
    expect(chat.host.textContent).toBe('stop it|my long message|offline');
    server.transcript = [said, asked];
    await chat.emit(ARRIVED);
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|which one?|my long message|offline');
    server.transcript = [said, asked, { id: 'b', role: 'user', text: 'my long message' }, { id: 'c', role: 'assistant', text: 'got it' }];
    await chat.emit(ARRIVED);
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|which one?|my long message|got it');
  } finally { await chat.close(); }
});

test('手机发来的“我不同意”不能抹去网页未发出的“同意”', async () => {
  const server = { transcript: [said] };
  const chat = await openMainChat(server);
  try {
    assistantApi.sendPiConversationMessage = async () => { throw new Error('offline'); };
    await act(async () => chat.state().setPrompt('同意'));
    await act(async () => chat.state().handleSend({ preventDefault() {} }));
    server.transcript = [said, { id: 'b', role: 'user', text: '我不同意' }];
    await chat.emit(ARRIVED);
    await chat.wait();
    expect(chat.host.textContent).toBe('stop it|我不同意|同意|offline');
  } finally { await chat.close(); }
});
