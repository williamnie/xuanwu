import { useEffect, useState } from 'react';
import { contactApi } from '../../api/contact.js';
import { onboardingApi } from '../../api/onboarding.js';
import { useI18n } from '../../i18n/context.js';
import { Actions, ErrorLine, PiCard, PiSay, Working } from './onboardingParts.jsx';
import SessionHooksControl from '../SessionHooksControl.jsx';
import OnboardingContactBind from './OnboardingContactBind.jsx';
import { browserTimeZone, reportSentence, scheduleLine } from './onboardingModel.js';
import { tx, txParts } from '../../i18n/tx.js';

const CHANNEL_LABELS = { feishu: tx('s.onboarding.OnboardingSetupSteps.1'), telegram: 'Telegram' };

// 第 4 步：联系渠道（机器人配好了就在这里选会话、发口令；没配才去设置页）；时区和作息按这台电脑猜好，用户点头。
export function OnboardingContactStep({ done, onDone, onOpenSettings }) {
  const { changeTimeZone, timeZone } = useI18n();
  const [contact, setContact] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    contactApi.getSettings().then(data => setContact(data?.settings || {})).catch(() => setContact({}));
    contactApi.getSchedule().then(data => setSchedule(data?.schedule || null)).catch(() => setSchedule(null));
  }, []);
  const guessed = timeZone.source === 'user' ? timeZone.time_zone : browserTimeZone() || timeZone.time_zone;
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      if (guessed && (timeZone.source !== 'user' || guessed !== timeZone.time_zone)) await changeTimeZone(guessed);
      onDone();
    } catch (err) {
      setError(err.message || tx('s.onboarding.OnboardingSetupSteps.2'));
    } finally {
      setBusy(false);
    }
  };
  if (done) return <PiSay><p className="onboarding-say">{tx('onboarding.contact.done', { channel: CHANNEL_LABELS[contact?.channel] || tx('s.onboarding.OnboardingSetupSteps.4'), timeZone: timeZone.time_zone })}</p></PiSay>;
  if (!contact) return <PiSay><Working>{tx('s.onboarding.OnboardingSetupSteps.7')}</Working></PiSay>;
  return (
    <PiSay>
      <p className="onboarding-say">{tx('s.onboarding.OnboardingSetupSteps.8')}</p>
      <PiCard>
        <OnboardingContactBind contact={contact} onChange={setContact} onOpenSettings={() => onOpenSettings('notifications')} />
        <details>
          <summary>{tx('s.onboarding.OnboardingSetupSteps.9')}</summary>
          <p className="onboarding-line">{tx('s.onboarding.OnboardingSetupSteps.10')}</p>
          <SessionHooksControl />
        </details>
        <p className="onboarding-line">{txParts(schedule ? 'onboarding.contact.guessedWithSchedule' : 'onboarding.contact.guessed', { zone: <strong>{guessed || tx('s.onboarding.OnboardingSetupSteps.12')}</strong>, schedule: schedule ? scheduleLine(schedule) : '' })}</p>
        <Actions>
          <button className="btn btn-primary" disabled={busy} onClick={confirm} type="button">{tx('s.onboarding.OnboardingSetupSteps.14')}</button>
          <button className="btn btn-secondary" onClick={() => onOpenSettings('preferences')} type="button">{tx('s.onboarding.OnboardingSetupSteps.15')}</button>
        </Actions>
        <ErrorLine error={error} />
      </PiCard>
    </PiSay>
  );
}

// 第 5 步：一段话讲边界。放权在结论旁边说"以后同类自动"，这里不让用户填规则表。
export function OnboardingBoundariesStep({ done, onDone }) {
  if (done) return <PiSay><p className="onboarding-say">{tx('s.onboarding.OnboardingSetupSteps.16')}</p></PiSay>;
  return (
    <PiSay>
      <p className="onboarding-say">{tx('s.onboarding.OnboardingSetupSteps.17')}</p>
      <PiCard>
        <ul className="onboarding-lines plain">
          <li><span>{tx('s.onboarding.OnboardingSetupSteps.18')}</span></li>
          <li><span>{tx('s.onboarding.OnboardingSetupSteps.19')}</span></li>
          <li><span>{tx('s.onboarding.OnboardingSetupSteps.20')}</span></li>
        </ul>
        <Actions><button className="btn btn-primary" onClick={onDone} type="button">{tx('s.onboarding.OnboardingSetupSteps.21')}</button></Actions>
      </PiCard>
    </PiSay>
  );
}

// 第 6 步：用过去 24 小时的真实消息汇报一次，然后带去待我处理。
export function OnboardingReportStep({ onFinish }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    onboardingApi.report().then(data => setReport(data?.report || null)).catch(err => setError(err.message || tx('s.onboarding.OnboardingSetupSteps.22')));
  }, []);
  if (!report && !error) return <PiSay><Working>{tx('s.onboarding.OnboardingSetupSteps.23')}</Working></PiSay>;
  return (
    <PiSay>
      <p className="onboarding-say">{reportSentence(report)}</p>
      {report?.needs_you?.length ? (
        <PiCard label={tx('s.onboarding.OnboardingSetupSteps.24')}>
          <ul className="onboarding-lines plain">{report.needs_you.map(item => <li key={item.ref}><span>{item.summary}</span></li>)}</ul>
        </PiCard>
      ) : null}
      {report?.triaging ? <p className="onboarding-note">{tx('onboarding.report.triaging', { count: report.triaging })}</p> : null}
      <ErrorLine error={error} />
      <Actions><button className="btn btn-primary" onClick={onFinish} type="button">{tx('s.onboarding.OnboardingSetupSteps.27')}</button></Actions>
    </PiSay>
  );
}
