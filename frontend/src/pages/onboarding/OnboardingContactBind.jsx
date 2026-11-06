import { useEffect, useState } from 'react';
import { contactApi } from '../../api/contact.js';
import { loadContactCandidates } from '../contact/contactTargets.js';
import { Actions, ErrorLine, Working } from './onboardingParts.jsx';
import { contactReady } from './onboardingReturn.js';

const CHANNEL_LABELS = { feishu: '飞书机器人', telegram: 'Telegram' };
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
      setError(err.message || '没弄成，再试一次');
    } finally {
      setBusy(false);
    }
  };

  if (bound) return <p className="onboarding-line"><strong>{CHANNEL_LABELS[contact.channel] || contact.channel}</strong> 已连接，我会在那里找你。</p>;
  if (binding) {
    return (
      <div className="onboarding-bind">
        <p className="onboarding-line">在 <strong>{CHANNEL_LABELS[contact?.channel] || '那个会话'}</strong> 里发这句（{expiresIn(binding.expires_at)}内有效）：</p>
        <code className="onboarding-bind-code">{binding.command}</code>
        <Working>在等你发… 收到会自动往下走</Working>
        <Actions><button className="btn btn-secondary" disabled={busy} onClick={startBinding} type="button">换一句口令</button></Actions>
        <ErrorLine error={error} />
      </div>
    );
  }
  if (ready) {
    return (
      <>
        <p className="onboarding-line">我会往 <strong>{CHANNEL_LABELS[contact.channel] || contact.channel}</strong> 发通知。想在那里直接回我「批准 12」，再确认一下是你本人：</p>
        <Actions><button className="btn btn-secondary" disabled={busy} onClick={startBinding} type="button">{busy ? '生成中…' : '生成口令'}</button></Actions>
        <ErrorLine error={error} />
      </>
    );
  }
  if (candidates === null) return <Working>正在看飞书、Telegram 机器人…</Working>;
  if (candidates.length === 0) {
    return (
      <>
        <p className="onboarding-line">现在只在网页里。想在手机上收到，先接一个飞书机器人或 Telegram（我带你去设置页，接好回来接着走）。</p>
        <Actions><button className="btn btn-secondary" onClick={onOpenSettings} type="button">去接机器人</button></Actions>
      </>
    );
  }
  return (
    <fieldset className="onboarding-bind">
      <legend className="onboarding-line">机器人已经接好了，选我找你的会话：</legend>
      {candidates.map(item => (
        <label className="onboarding-bind-option" key={item.key}>
          <input checked={choice === item.key} name="onboarding-contact" onChange={() => setChoice(item.key)} type="radio" />
          <span>{item.label}</span>
        </label>
      ))}
      <Actions><button className="btn btn-secondary" disabled={busy || !choice} onClick={startBinding} type="button">{busy ? '生成中…' : '用这个会话'}</button></Actions>
      <ErrorLine error={error} />
    </fieldset>
  );
}

function expiresIn(value) {
  const minutes = Math.round((Date.parse(value) - Date.now()) / 60_000);
  return Number.isFinite(minutes) && minutes > 0 ? `${minutes} 分钟` : '一会儿';
}
