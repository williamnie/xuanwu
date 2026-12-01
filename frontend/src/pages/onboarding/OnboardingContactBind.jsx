import { useEffect, useState } from 'react';
import { contactApi } from '../../api/contact.js';
import { loadContactCandidates } from '../contact/contactTargets.js';
import { Actions, ErrorLine, Working } from './onboardingParts.jsx';
import { contactReady } from './onboardingReturn.js';
import { tx, txParts } from '../../i18n/tx.js';

const CHANNEL_LABELS = { feishu: tx('s.onboarding.OnboardingContactBind.1'), telegram: 'Telegram' };
const POLL_MS = 3000;

// 上手第 3 步里的绑定（personal-agent-experience 10.2）：机器人已经配好时，选会话、出口令、等你发，
// 全在这里做完；只有机器人还没配时才带去设置页。
export default function OnboardingContactBind({ contact, onChange, onOpenSettings }) {
  const [candidates, setCandidates] = useState(null);
  const [choice, setChoice] = useState('');
  const [binding, setBinding] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = contactReady(contact);
  const bound = ready && Boolean(contact.user_id);

  useEffect(() => {
    if (ready) return undefined;
    let alive = true;
    void loadContactCandidates().then(result => {
      if (!alive) return;
      setCandidates(result.candidates);
      setChoice(current => current || result.candidates[0]?.key || '');
    });
    return () => { alive = false; };
  }, [ready]);

  useEffect(() => {
    if (!binding || bound) return undefined;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const data = await contactApi.getSettings();
        if (alive && data?.settings?.user_id) { setBinding(null); onChange(data.settings); }
      } catch { /* 下一轮再看 */ }
    }, POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [binding, bound, onChange]);

  const startBinding = async () => {
    setBusy(true);
    setError('');
    try {
      let settings = contact;
      if (!ready) {
        const picked = candidates?.find(item => item.key === choice);
        if (!picked) return;
        const saved = await contactApi.saveSettings({
          channel: picked.channel, chat_id: picked.chatId,
          daily_limit: Number(contact?.daily_limit ?? 100), urgent_per_day: Number(contact?.urgent_per_day ?? 3), notify_pending: contact?.notify_pending !== false,
        });
        settings = saved?.settings || settings;
        onChange(settings);
      }
      setBinding(await contactApi.createBinding());
    } catch (err) {
      setError(err.message || tx('s.onboarding.OnboardingContactBind.2'));
    } finally {
      setBusy(false);
    }
  };

  if (bound) return <p className="onboarding-line">{txParts('onboarding.bind.connected', { channel: <strong>{CHANNEL_LABELS[contact.channel] || contact.channel}</strong> })}</p>;
  if (binding) {
    return (
      <div className="onboarding-bind">
        <p className="onboarding-line">{txParts('onboarding.bind.sendCode', { channel: <strong>{CHANNEL_LABELS[contact?.channel] || tx('s.onboarding.OnboardingContactBind.5')}</strong>, expires: expiresIn(binding.expires_at) })}</p>
        <code className="onboarding-bind-code">{binding.command}</code>
        <Working>{tx('s.onboarding.OnboardingContactBind.8')}</Working>
        <Actions><button className="btn btn-secondary" disabled={busy} onClick={startBinding} type="button">{tx('s.onboarding.OnboardingContactBind.9')}</button></Actions>
        <ErrorLine error={error} />
      </div>
    );
  }
  if (ready) {
    return (
      <>
        <p className="onboarding-line">{txParts('onboarding.bind.confirmSelf', { channel: <strong>{CHANNEL_LABELS[contact.channel] || contact.channel}</strong> })}</p>
        <Actions><button className="btn btn-secondary" disabled={busy} onClick={startBinding} type="button">{busy ? tx('s.onboarding.OnboardingContactBind.12') : tx('s.onboarding.OnboardingContactBind.13')}</button></Actions>
        <ErrorLine error={error} />
      </>
    );
  }
  if (candidates === null) return <Working>{tx('s.onboarding.OnboardingContactBind.14')}</Working>;
  if (candidates.length === 0) {
    return (
      <>
        <p className="onboarding-line">{tx('s.onboarding.OnboardingContactBind.15')}</p>
        <Actions><button className="btn btn-secondary" onClick={onOpenSettings} type="button">{tx('s.onboarding.OnboardingContactBind.16')}</button></Actions>
      </>
    );
  }
  return (
    <fieldset className="onboarding-bind">
      <legend className="onboarding-line">{tx('s.onboarding.OnboardingContactBind.17')}</legend>
      {candidates.map(item => (
        <label className="onboarding-bind-option" key={item.key}>
          <input checked={choice === item.key} name="onboarding-contact" onChange={() => setChoice(item.key)} type="radio" />
          <span>{item.label}</span>
        </label>
      ))}
      <Actions><button className="btn btn-secondary" disabled={busy || !choice} onClick={startBinding} type="button">{busy ? tx('s.onboarding.OnboardingContactBind.12') : tx('s.onboarding.OnboardingContactBind.18')}</button></Actions>
      <ErrorLine error={error} />
    </fieldset>
  );
}

function expiresIn(value) {
  const minutes = Math.round((Date.parse(value) - Date.now()) / 60_000);
  return Number.isFinite(minutes) && minutes > 0 ? tx('s.onboarding.OnboardingContactBind.19', { minutes }) : tx('s.onboarding.OnboardingContactBind.20');
}
