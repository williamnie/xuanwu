import { request, sharedRead } from './base.js';

// 上手（docs/design/personal-agent-experience.md 第 4 节）。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const onboardingApi = {
  get: options => sharedRead('/api/pi/onboarding', 5_000, options),
  setStep: (step, status) => post(`/api/pi/onboarding/steps/${encodeURIComponent(step)}`, { status }),
  dismiss: (dismissed = true) => post('/api/pi/onboarding/dismiss', { dismissed }),
  scan: () => post('/api/pi/onboarding/know/scan'),
  authorizeFolder: dir => post('/api/pi/onboarding/know/folder', { dir }),
  accept: ({ about, habits, addPaths }) => post('/api/pi/onboarding/know/accept', { about, habits, add_paths: addPaths }),
  report: () => request('/api/pi/onboarding/report'),
  say: text => post('/api/pi/onboarding/say', { text }),
};
