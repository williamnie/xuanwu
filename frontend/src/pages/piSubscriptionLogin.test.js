import assert from 'node:assert/strict';
import test from 'node:test';
import { credentialReady } from './piCredentialSource.js';
import { formFromState, providerPayload } from './piAgentSettingsForm.js';
import { piConnectionStatus } from './piConnectionStatus.js';
import {
  GENERIC_OAUTH_API, importResultMessage, isOAuthApi, loginInteraction, subscriptionConfigured,
  subscriptionForm, subscriptionProviderForForm, subscriptionStatusLabel,
} from './piSubscriptionLogin.js';

const apiForm = { api: 'openai-responses', apiKey: '', baseUrl: 'https://api.example.invalid/v1', credentialSource: 'stored', modelId: 'm', modelProvider: 'openai', userAgent: '' };

test('subscription connections: Codex keeps its own API, other providers use pi-oauth without base URL or key', () => {
  assert.equal(isOAuthApi('openai-codex-responses'), true);
  assert.equal(isOAuthApi(GENERIC_OAUTH_API), true);
  assert.equal(isOAuthApi('anthropic'), false);
  const next = subscriptionForm({ ...apiForm, apiKey: 'typed' }, 'anthropic');
  assert.deepEqual({ api: next.api, apiKey: next.apiKey, baseUrl: next.baseUrl, modelProvider: next.modelProvider, modelId: next.modelId }, { api: 'pi-oauth', apiKey: '', baseUrl: '', modelProvider: 'anthropic', modelId: '' });
  assert.equal(subscriptionForm({ ...next, modelId: 'claude-x' }, 'anthropic').modelId, 'claude-x');
  assert.equal(subscriptionProviderForForm(next), 'anthropic');
  assert.equal(subscriptionProviderForForm({ ...apiForm, api: 'openai-codex-responses' }), 'openai-codex');
  assert.equal(subscriptionProviderForForm(apiForm), '');
  assert.deepEqual(providerPayload(next).auth, 'oauth');
  assert.equal(Object.hasOwn(providerPayload(apiForm), 'auth'), false);
});

test('readiness of a pi-oauth connection comes from that provider\'s own login state', () => {
  const form = subscriptionForm(apiForm, 'anthropic');
  const codex = { pi_oauth: { configured: true } };
  assert.equal(credentialReady(form, codex, {}), false);
  assert.equal(credentialReady(form, codex, { anthropic: { configured: true } }), true);
  assert.equal(credentialReady({ ...apiForm, api: 'openai-codex-responses' }, codex, {}), true);
  assert.equal(subscriptionConfigured('openai-codex', codex, {}), true);
  assert.equal(subscriptionConfigured('github-copilot', codex, { 'github-copilot': { configured: false } }), false);
  assert.deepEqual(piConnectionStatus({ form: { ...form, modelId: 'claude-x' }, oauthStatus: codex, subscriptionStatuses: { anthropic: { configured: true } } }), { authorized: true, model: 'untested' });
});

test('saved default on a subscription provider without a model connection loads as pi-oauth', () => {
  const supervisor = { model_provider: 'anthropic', model_id: 'claude-x', enabled: 1, credential_source: 'stored' };
  assert.equal(formFromState(supervisor, [], [{ id: 'anthropic', configured: true }]).api, 'pi-oauth');
  assert.equal(formFromState(supervisor, [], [{ id: 'anthropic', configured: true }]).baseUrl, '');
  assert.equal(formFromState(supervisor, [{ id: 'anthropic', api: 'anthropic', base_url: 'https://api.anthropic.com/v1' }], [{ id: 'anthropic' }]).api, 'anthropic');
  assert.equal(formFromState({ ...supervisor, model_provider: 'openai-codex' }, [], [{ id: 'openai-codex' }]).api, 'openai-codex-responses');
  assert.equal(formFromState(supervisor, [], []).api, 'openai-responses');
});

test('login interaction exposes the latest link, device code, progress and only a pending prompt', () => {
  const status = {
    status: 'pending',
    prompt: { id: 3, type: 'manual_code', message: 'paste' },
    events: [
      { type: 'auth_url', url: 'https://login.example.invalid/1', instructions: 'old' },
      { type: 'device_code', userCode: 'ABCD-1234', verificationUri: 'https://device.example.invalid' },
      { type: 'progress', message: 'waiting' },
      { type: 'auth_url', url: 'https://login.example.invalid/2' },
    ],
  };
  assert.deepEqual(loginInteraction(status), {
    authUrl: 'https://login.example.invalid/2',
    instructions: '',
    deviceCode: { userCode: 'ABCD-1234', verificationUri: 'https://device.example.invalid' },
    progress: 'waiting',
    prompt: status.prompt,
  });
  assert.equal(loginInteraction({ ...status, status: 'authenticated' }).prompt, null);
  assert.deepEqual(loginInteraction(null), { authUrl: '', instructions: '', deviceCode: null, progress: '', prompt: null });
  assert.equal(loginInteraction({ status: 'pending', auth_url: 'https://legacy.example.invalid' }).authUrl, 'https://legacy.example.invalid');
});

test('status labels and import summary are plain Chinese without credentials', () => {
  assert.deepEqual(subscriptionStatusLabel({ status: 'pending' }, false), { tone: 'pending', text: '等待授权' });
  assert.deepEqual(subscriptionStatusLabel({ status: 'error' }, true), { tone: 'error', text: '授权失败' });
  assert.deepEqual(subscriptionStatusLabel({ status: 'idle' }, true), { tone: 'ready', text: '已授权' });
  assert.deepEqual(subscriptionStatusLabel(null, false), { tone: 'idle', text: '未授权' });
  assert.equal(importResultMessage({ imported: ['anthropic'], skipped: ['openai'] }), '已导入 anthropic；已有、未覆盖 openai');
  assert.equal(importResultMessage({ imported: [], skipped: [] }), '本机 Pi 没有可导入的凭据');
});
