import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultConversationId, MAIN_CONVERSATION_ID } from './piChatState.js';

test('没有指定会话时，网页默认打开和手机共用的主对话', () => {
  assert.equal(defaultConversationId([{ id: 'c1' }, { id: MAIN_CONVERSATION_ID }]), MAIN_CONVERSATION_ID);
});

test('有正在跑的会话时先接上它', () => {
  assert.equal(defaultConversationId([{ id: MAIN_CONVERSATION_ID }, { id: 'c2', runtime_status: 'running' }]), 'c2');
});

test('主对话还不存在时不强行选', () => {
  assert.equal(defaultConversationId([{ id: 'c1' }]), '');
});
