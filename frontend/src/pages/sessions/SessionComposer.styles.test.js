import { readStylesheet } from '../../../test-support/readStylesheet.js';
import { readSessionPageSource, readSessionComposerSource } from '../../../test-support/sessionTestSources.js';
import assert from 'node:assert/strict';

import test from 'node:test';

const css = readStylesheet(new URL('./SessionComposer.css', import.meta.url));
const source = readSessionComposerSource();
const sessionsSource = readSessionPageSource();

function ruleFor(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[1];
}

test('queued messages stay compact directly above composer input', () => {
  const panelRule = ruleFor('.session-message-queue-panel');
  const itemRule = ruleFor('.session-message-queue-item');
  const textRule = ruleFor('.session-message-queue-text');

  assert.match(panelRule, /margin-bottom:\s*var\(--space-1-5\)/);
  assert.match(itemRule, /border-radius:\s*var\(--radius-md\)/);
  assert.match(itemRule, /padding:\s*var\(--space-1-5\)\s+var\(--space-2\)/);
  assert.match(textRule, /text-overflow:\s*ellipsis/);
  assert.match(textRule, /white-space:\s*nowrap/);
});

test('running composer defaults to guidance without top queue hint', () => {
  assert.match(source, /running && onFollowModeChange && canSend/);
  assert.match(source, /<ComposerModeSwitch value=\{followMode\}/);
  assert.match(source, /followMode = true/);
  assert.match(sessionsSource, /\[followRunningTurn,\s*setFollowRunningTurn\]\s*=\s*useState\(true\)/);
  assert.doesNotMatch(css, /session-message-queue-hint/);
  assert.doesNotMatch(source, /className="session-message-queue-hint" role="status"/);
  assert.doesNotMatch(source, /发送会排队为下一条/);
});

test('session send clears the draft while the provider request is pending', () => {
  assert.match(sessionsSource, /setSending\(true\);\s*clearMessageDraft\(\);\s*try \{\s*await startSessionMessage/);
  assert.match(sessionsSource, /catch \(err\) \{\s*restoreMessageDraft\(promptText, referencesSnapshot\)/);
});

test('running stop action is visibly distinct from disabled sending spinner', () => {
  const stopRule = ruleFor('.session-composer-circle.stop');
  assert.match(source, /className="session-composer-circle stop"/);
  assert.doesNotMatch(stopRule, /animation:/);
  assert.match(stopRule, /background:\s*var\(--error\)/);
  assert.match(stopRule, /color:\s*var\(--button-primary-fg\)/);
  assert.doesNotMatch(css, /@keyframes composer-stop-pulse/);
});

test('session composer exposes a speed control backed by service tier', () => {
  assert.match(source, /SERVICE_TIER_STANDARD/);
  assert.match(source, /className="speed"/);
  assert.match(source, /onSettingChange\('serviceTier', value\)/);
  assert.match(source, /serviceTierOptions\(effectiveModel, settings\.serviceTier\)/);
});

test('session model remains a provider-scoped selector when discovery is unverified', () => {
  assert.match(source, /availableProviderModels\(models\)/);
  assert.match(source, /availableProviderModelValue\(settings\.model, modelOptions\)/);
  assert.match(source, /title=\{modelHint\(modelsLoading, modelsError\)\}/);
  assert.match(source, /modelOptions\.map\(\(model\) => <option/);
  assert.doesNotMatch(source, /手动填写模型 ID|<input|<datalist/);
  assert.doesNotMatch(css, /session-composer-model-manual/);
  assert.match(source, /providerReportsModelEfforts\(provider\)/);
  assert.match(source, /当前模型不支持/);
});
