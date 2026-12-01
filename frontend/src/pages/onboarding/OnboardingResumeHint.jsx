import { useEffect, useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { resumeHint, stepLabel } from './onboardingModel.js';
import './PersonalOnboarding.css';
import { tx } from '../../i18n/tx.js';

// 待我处理顶部：上手开始过但没做完时提示一行，点"继续"回到上手对话。
export default function OnboardingResumeHint({ onOpen }) {
  const [hint, setHint] = useState(null);
  useEffect(() => {
    let alive = true;
    onboardingApi.get().then(view => { if (alive) setHint(resumeHint(view)); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!hint) return null;
  return (
    <div className="onboarding-resume" role="status">
      <span className="status-dot personal-onboarding-dot" aria-hidden="true" />
      <p>{hint.step ? tx('onboarding.resume.leftWithStep', { count: hint.left, step: stepLabel(hint.step) }) : tx('onboarding.resume.left', { count: hint.left })}</p>
      <button className="btn btn-secondary" onClick={onOpen} type="button">{tx('s.onboarding.OnboardingResumeHint.5')}</button>
    </div>
  );
}
