import { tx } from '../../i18n/tx.js';
// 从上手对话临时去设置页时记一笔（personal-agent-experience 10.2）：设置页顶部挂回程条，
// 回到待我处理时自动接着打开上手。只存在本标签页的 sessionStorage 里，读写失败当作没有。

const KEY = 'xuanwu-onboarding-return';

export const RETURN_STEP_LABELS = Object.freeze({
  contact: tx('s.onboarding.onboardingReturn.1'),
  model: tx('s.onboarding.onboardingReturn.2'),
  preferences: tx('s.onboarding.onboardingReturn.3'),
});

export function rememberOnboardingReturn(step, storage = globalThis.sessionStorage) {
  try { storage?.setItem(KEY, JSON.stringify({ step: String(step || ''), at: Date.now() })); } catch { /* 不可用时只是没有回程条 */ }
}

export function readOnboardingReturn(storage = globalThis.sessionStorage) {
  try {
    const value = JSON.parse(storage?.getItem(KEY) || 'null');
    return value && typeof value.step === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function clearOnboardingReturn(storage = globalThis.sessionStorage) {
  try { storage?.removeItem(KEY); } catch { /* 同上 */ }
}

/** 设置页的哪个分区对应上手的哪一步。 */
export function returnStepForSection(section) {
  if (section === 'notifications') return 'contact';
  if (section === 'pi-agent' || section === 'agents') return 'model';
  return 'preferences';
}

/** 联系渠道是不是已经能用：选了渠道和会话即可收通知（本人绑定在后面再做也行）。 */
export function contactReady(settings) {
  return Boolean(settings?.channel && settings?.chat_id);
}
