import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { contactApi } from '../../api/contact.js';
import { connectorsApi } from '../../api/connectors.js';
import { contactReady, readOnboardingReturn, RETURN_STEP_LABELS } from './onboardingReturn.js';
import './PersonalOnboarding.css';
import { tx } from '../../i18n/tx.js';

const POLL_MS = 4000;

// 设置页顶部的回程条（personal-agent-experience 10.2）：从上手过来的才显示。
// 第 3 步时轮询联系渠道和机器人配置，接好后变成主按钮"回到上手"。
export default function OnboardingReturnBar({ onReturn }) {
  const [pending] = useState(() => readOnboardingReturn());
  const [state, setState] = useState({ bot: false, ready: false });
  useEffect(() => {
    if (pending?.step !== 'contact') return undefined;
    let alive = true;
    const check = async () => {
      const [contact, feishu, telegram] = await Promise.allSettled([contactApi.getSettings(), connectorsApi.getFeishuSettings(), connectorsApi.getTelegramSettings()]);
      if (!alive) return;
      const configured = [feishu, telegram].some(result => result.status === 'fulfilled' && result.value?.enabled && result.value?.status === 'configured');
      setState({ bot: configured, ready: contact.status === 'fulfilled' && contactReady(contact.value?.settings) });
    };
    void check();
    const timer = window.setInterval(check, POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [pending]);
  if (!pending) return null;
  const done = state.ready || state.bot;
  const label = RETURN_STEP_LABELS[pending.step] || tx('s.onboarding.OnboardingReturnBar.1');
  return (
    <div className={`onboarding-return ${done ? 'is-done' : ''}`} role="status">
      <span className={`status-dot ${done ? 'active' : 'onboarding-return-dot'}`} aria-hidden="true" />
      <p>
        <strong>{done ? (state.ready ? tx('s.onboarding.OnboardingReturnBar.2') : tx('s.onboarding.OnboardingReturnBar.3')) : tx('s.onboarding.OnboardingReturnBar.4', { label })}</strong>
        <span>{done ? (state.ready ? tx('s.onboarding.OnboardingReturnBar.5') : tx('s.onboarding.OnboardingReturnBar.6')) : tx('s.onboarding.OnboardingReturnBar.7')}</span>
      </p>
      <button className={`btn ${done ? 'btn-primary' : 'btn-secondary'}`} onClick={onReturn} type="button">{tx('s.onboarding.OnboardingReturnBar.8')} <ArrowRight size={13} /></button>
    </div>
  );
}
