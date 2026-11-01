import assert from 'node:assert/strict';
import test from 'node:test';
import { draftChanged, draftFromPolicy, draftValid, policyPayload, providerSuggestions, resolvedLabel } from './piModelPolicy.js';

const chat = { provider: 'anthropic', model: 'chat-model' };

test('purposes left on follow are sent as null so they fall back to the chat model', () => {
  const draft = draftFromPolicy({ chat, triage: { provider: 'openai', model: 'small' }, memory: null });
  assert.deepEqual(draft.triage, { custom: true, provider: 'openai', model: 'small' });
  assert.deepEqual(draft.memory, { custom: false, provider: '', model: '' });
  assert.deepEqual(policyPayload(chat, draft), { chat, triage: { provider: 'openai', model: 'small' }, memory: null, brief: null, notification: null });
});

test('custom purposes need both provider and model; changes are detected against the saved policy', () => {
  const stored = { chat, triage: null };
  const draft = draftFromPolicy(stored);
  assert.equal(draftChanged(draft, stored), false);
  const custom = { ...draft, brief: { custom: true, provider: 'openai', model: '' } };
  assert.equal(draftValid(custom), false);
  assert.equal(draftChanged(custom, stored), true);
  const filled = { ...custom, brief: { custom: true, provider: ' openai ', model: ' brief ' } };
  assert.equal(draftValid(filled), true);
  assert.deepEqual(policyPayload(chat, filled).brief, { provider: 'openai', model: 'brief' });
  assert.equal(draftChanged(draftFromPolicy({ chat, brief: { provider: 'openai', model: 'brief' } }), { chat, brief: { provider: 'openai', model: 'brief' } }), false);
});

test('resolved labels name the source and provider suggestions merge connections and signed-in providers', () => {
  assert.equal(resolvedLabel({ provider: 'openai', model: 'small', source: 'purpose' }), 'openai / small · 单独指定');
  assert.equal(resolvedLabel({ provider: 'anthropic', model: 'chat-model', source: 'chat' }), 'anthropic / chat-model · 跟随对话模型');
  assert.equal(resolvedLabel(null), '未配置');
  assert.deepEqual(
    providerSuggestions([{ id: 'openai' }, { id: 'anthropic' }], [{ id: 'github-copilot', configured: true }, { id: 'xai', configured: false }], chat),
    ['anthropic', 'openai', 'github-copilot'],
  );
});
