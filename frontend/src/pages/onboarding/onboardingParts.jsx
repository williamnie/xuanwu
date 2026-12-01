import { Loader2 } from 'lucide-react';
import { tx } from '../../i18n/tx.js';

// 上手对话的基本零件：Pi 说话（方形头像 + 纯文本，不用气泡）、用户说的话（气泡）、Pi 做好的结果卡片。

export function PiSay({ children, muted = false }) {
  return (
    <div className={`onboarding-pi${muted ? ' muted' : ''}`}>
      <span aria-hidden="true" className="onboarding-avatar">{tx('s.onboarding.onboardingParts.1')}</span>
      <div className="onboarding-pi-body">{children}</div>
    </div>
  );
}

export function MeSay({ children }) {
  return <div className="onboarding-me">{children}</div>;
}

export function PiCard({ children, label }) {
  return (
    <div className="onboarding-card">
      {label ? <span className="onboarding-label">{label}</span> : null}
      {children}
    </div>
  );
}

export function Actions({ children }) {
  return <div className="onboarding-actions">{children}</div>;
}

export function Working({ children }) {
  return <p className="onboarding-working" role="status"><Loader2 className="spin-animation" size={14} /> {children}</p>;
}

export function ErrorLine({ error }) {
  return error ? <p className="onboarding-error" role="alert">{error}</p> : null;
}
