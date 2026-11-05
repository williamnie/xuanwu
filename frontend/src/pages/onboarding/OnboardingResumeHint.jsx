import { useEffect, useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { resumeHint, stepLabel } from './onboardingModel.js';
import './PersonalOnboarding.css';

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
      <p>上手还差 {hint.left} 步{hint.step ? `：${stepLabel(hint.step)}` : ''}。Pi 知道得越多，替你分拣得越准。</p>
      <button className="btn btn-secondary" onClick={onOpen} type="button">继续</button>
    </div>
  );
}
