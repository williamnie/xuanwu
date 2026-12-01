import { expect, test } from 'bun:test';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import { renderToStaticMarkup } from 'react-dom/server';
import OnboardingContactBind from './OnboardingContactBind.jsx';
import {
  clearOnboardingReturn, contactReady, readOnboardingReturn, rememberOnboardingReturn, returnStepForSection,
} from './onboardingReturn.js';

// 上手不再把人丢在设置页（personal-agent-experience 10.2）。全部为构造数据。
function memoryStorage() {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}

test('going to settings from onboarding is remembered for this tab and cleared on return', () => {
  const storage = memoryStorage();
  expect(readOnboardingReturn(storage)).toBeNull();
  rememberOnboardingReturn(returnStepForSection('notifications'), storage);
  expect(readOnboardingReturn(storage).step).toBe('contact');
  clearOnboardingReturn(storage);
  expect(readOnboardingReturn(storage)).toBeNull();
  expect(readOnboardingReturn({ getItem: () => { throw new Error('blocked'); } })).toBeNull();
  expect(returnStepForSection('preferences')).toBe('preferences');
});

test('a contact channel counts as ready once a channel and chat are chosen', () => {
  expect(contactReady({ channel: 'feishu', chat_id: 'oc_1' })).toBe(true);
  expect(contactReady({ channel: 'feishu', chat_id: '' })).toBe(false);
  expect(contactReady(null)).toBe(false);
});

test('the contact step binds in place: bound shows the channel, chosen-but-unbound offers a pass phrase', () => {
  const bound = renderToStaticMarkup(<OnboardingContactBind contact={{ channel: 'feishu', chat_id: 'oc_1', user_id: 'ou_1' }} onChange={() => {}} onOpenSettings={() => {}} />);
  expect(bound).toContain('飞书机器人');
  expect(bound).toContain('已连接');
  const unbound = renderToStaticMarkup(<OnboardingContactBind contact={{ channel: 'telegram', chat_id: '42' }} onChange={() => {}} onOpenSettings={() => {}} />);
  expect(unbound).toContain('生成口令');
  const loading = renderToStaticMarkup(<OnboardingContactBind contact={{}} onChange={() => {}} onOpenSettings={() => {}} />);
  expect(loading).toContain('正在看');
});

test('settings shows the return bar and the home page resumes onboarding', () => {
  const app = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
  expect(app).toContain('<OnboardingReturnBar onReturn={resumeOnboarding} />');
  expect(app).toMatch(/rememberOnboardingReturn\(returnStepForSection\(section\)\)/);
  expect(app).toMatch(/currentPage === 'inbox' && readOnboardingReturn\(\)\) resumeOnboarding\(\)/);
});
