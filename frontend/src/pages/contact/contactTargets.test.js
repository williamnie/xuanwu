import assert from 'node:assert/strict';
import test from 'node:test';
import { contactTargetCandidate, contactTargetLabel, loadContactCandidates, testDeliveryMessage } from './contactTargets.js';

test('only enabled configured chat targets become candidates; user targets and allowlists never substitute', () => {
  const source = { enabled: true, status: 'configured', default_chat_id: 'oc_example_private', default_user_id: 'ou_not_a_chat', allowed_chat_ids: ['oc_allowed'] };
  assert.equal(contactTargetCandidate('feishu', source).chatId, 'oc_example_private');
  assert.equal(contactTargetCandidate('feishu', { ...source, enabled: false }), null);
  assert.equal(contactTargetCandidate('feishu', { ...source, status: 'missing_credentials' }), null);
  assert.equal(contactTargetCandidate('feishu', { ...source, default_chat_id: '' }), null);
  assert.ok(!contactTargetLabel('feishu', source.default_chat_id).includes(source.default_chat_id));
  assert.equal(contactTargetLabel('telegram', '123'), 'Telegram · …3');
});

test('dual platforms are offered separately without electing an owner or copying user ids', async () => {
  const value = await loadContactCandidates({
    getFeishuSettings: async () => ({ enabled: true, status: 'configured', default_chat_id: 'oc_example_private', default_user_id: 'ou_principal' }),
    getTelegramSettings: async () => ({ enabled: true, status: 'configured', default_chat_id: '123456789', allowed_user_ids: ['123456789'] }),
  });
  assert.deepEqual(value.candidates.map(candidate => candidate.channel), ['feishu', 'telegram']);
  assert.equal(value.candidates.every(candidate => !('userId' in candidate)), true);
  assert.deepEqual(value.notices, []);
});

test('one connector failure keeps the other candidate usable and warns about the missing platform', async () => {
  const value = await loadContactCandidates({
    getFeishuSettings: async () => { throw new Error('unavailable'); },
    getTelegramSettings: async () => ({ enabled: true, status: 'configured', default_chat_id: '123456789' }),
  });
  assert.equal(value.candidates.length, 1);
  assert.equal(value.candidates[0].channel, 'telegram');
  assert.match(value.notices.join(''), /飞书.*读取失败/);
});

test('legacy direct user targets require a chat instead of being treated as conversation ids', async () => {
  const value = await loadContactCandidates({
    getFeishuSettings: async () => ({ enabled: true, status: 'configured', default_user_id: 'ou_principal' }),
    getTelegramSettings: async () => ({ enabled: false }),
  });
  assert.deepEqual(value.candidates, []);
  assert.match(value.notices.join(''), /只配置了用户收件人/);
});

test('test delivery distinguishes queued from actually delivered', () => {
  assert.equal(testDeliveryMessage('queued'), '测试消息已排队，等待送达');
  assert.equal(testDeliveryMessage('sent'), '测试消息已送达');
  assert.match(testDeliveryMessage('failed'), /未送达/);
});
