import { readAppSource } from '../../../test-support/readAppSource.js';

import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import test from 'node:test';
import { translate } from '../../i18n/translations.js';

const connectorSource = readFileSync(new URL('./OnboardingSupervisorConnection.jsx', import.meta.url), 'utf8');
const appSource = readAppSource();
const supervisorStateSource = [
  '../piAgentSettingsState.js',
  '../piAgentConnectionActions.js',
  '../piAgentSettingsPersistence.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

test('first run goes through the personal onboarding; the model screen reuses this connection form', () => {
  assert.match(appSource, /useOnboardingGate/);
  assert.match(appSource, /<PersonalOnboarding/);
  assert.doesNotMatch(appSource, /OnboardingPage|FirstDeliveryGuide|firstRunOnboarding/);
  const onboarding = readFileSync(new URL('../onboarding/PersonalOnboarding.jsx', import.meta.url), 'utf8');
  assert.match(onboarding, /<OnboardingSupervisorConnection onComplete=/);
  assert.match(connectorSource, /import '\.\/OnboardingSupervisorConnection\.css'/);
});

test('onboarding Supervisor keeps only compatible API families and subscription sign-in at the first level', () => {
  assert.match(connectorSource, /OPENAI-COMPATIBLE API/);
  assert.match(connectorSource, /ANTHROPIC-COMPATIBLE API/);
  assert.match(connectorSource, /t\('credential.storedLogin'\)/);
  assert.equal(translate('zh-CN', 'credential.storedLogin'), '订阅账号登录');
  // TD-8：订阅登录与设置页共用同一个面板（任意 Pi SDK OAuth 服务商）。
  assert.match(connectorSource, /<SubscriptionLoginPanel showLocalImport=\{false\} state=\{state\} \/>/);
  assert.match(connectorSource, /isOAuthApi\(state\.form\.api\)/);
  assert.match(connectorSource, /openai-responses/);
  assert.match(connectorSource, /openai-completions/);
  assert.doesNotMatch(connectorSource, /GOOGLE GEMINI|GEMINI API/);
  assert.match(connectorSource, /credential\.onboardingNote/);
});

test('Supervisor connection mutations invalidate stale successful tests before save', () => {
  assert.match(supervisorStateSource, /connectionAttemptRef = useRef\(0\)/);
  assert.match(supervisorStateSource, /if \(!isCurrent\(\)\) return null/);
  assert.match(supervisorStateSource, /if \(CONNECTION_FIELDS\.has\(key\)\) \{\s*invalidateConnectionTest\(\)/);
  assert.match(supervisorStateSource, /await refreshAfterSave\(setProviders, setForm\);\s*return true/);
});
