import { useEffect, useState } from 'react';
import { contactApi } from '../../api/contact.js';
import { onboardingApi } from '../../api/onboarding.js';
import { useI18n } from '../../i18n/context.js';
import { Actions, ErrorLine, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { browserTimeZone, reportSentence, scheduleLine } from './onboardingModel.js';

const CHANNEL_LABELS = { feishu: '飞书机器人', telegram: 'Telegram' };

// 第 3 步：联系渠道（绑定要在飞书 / Telegram 里发口令，带去设置页做）；时区和作息按这台电脑猜好，用户点头。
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
      setError(err.message || '没保存上');
    } finally {
      setBusy(false);
    }
  };
  if (done) return <PiSay><p className="onboarding-say">怎么找你定好了：{CHANNEL_LABELS[contact?.channel] || '只在网页里'}，时区 {timeZone.time_zone}。</p></PiSay>;
  if (!contact) return <PiSay><Working>正在看联系渠道…</Working></PiSay>;
  const bound = Boolean(contact.channel && contact.chat_id);
  return (
    <PiSay>
      <p className="onboarding-say">有要你拍板的事，我怎么找你？</p>
      <PiCard>
        {bound ? (
          <p className="onboarding-line"><strong>{CHANNEL_LABELS[contact.channel]}</strong> 已连接，我会在那里找你。</p>
        ) : (
          <>
            <p className="onboarding-line">现在只在网页里。想在手机上收到，就绑一个飞书机器人或 Telegram（要在那边发一句口令，我带你去设置页）。</p>
            <Actions><button className="btn btn-secondary" onClick={() => onOpenSettings('notifications')} type="button">去绑定</button></Actions>
          </>
        )}
        <p className="onboarding-line">按这台电脑猜的：时区 <strong>{guessed || '未知'}</strong>{schedule ? `，${scheduleLine(schedule)}` : '。'}</p>
        <Actions>
          <button className="btn btn-primary" disabled={busy} onClick={confirm} type="button">就这样</button>
          <button className="btn btn-secondary" onClick={() => onOpenSettings('preferences')} type="button">改一下</button>
        </Actions>
        <ErrorLine error={error} />
      </PiCard>
    </PiSay>
  );
}

// 第 4 步：一段话讲边界。放权在结论旁边说"以后同类自动"，这里不让用户填规则表。
export function OnboardingBoundariesStep({ done, onDone }) {
  if (done) return <PiSay><p className="onboarding-say">做事的边界说好了：先起草、建待办和 issue，发消息前问你。</p></PiSay>;
  return (
    <PiSay>
      <p className="onboarding-say">说一下我会怎么做事：</p>
      <PiCard>
        <ul className="onboarding-lines plain">
          <li><span>同事找你的事，我先分拣：闲聊不管，要你做的记成待办，工程活建好 issue 再问你开不开始。</span></li>
          <li><span>回复我只起草，不替你发；对外发消息、花钱、删东西，一定先问你。</span></li>
          <li><span>你在某件事旁边说"以后同类自动"，我才会放开这一类。</span></li>
        </ul>
        <Actions><button className="btn btn-primary" onClick={onDone} type="button">好，就这样</button></Actions>
      </PiCard>
    </PiSay>
  );
}

// 第 5 步：用过去 24 小时的真实消息汇报一次，然后带去待我处理。
export function OnboardingReportStep({ onFinish }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    onboardingApi.report().then(data => setReport(data?.report || null)).catch(err => setError(err.message || '读不到消息'));
  }, []);
  if (!report && !error) return <PiSay><Working>正在看过去 24 小时的消息…</Working></PiSay>;
  return (
    <PiSay>
      <p className="onboarding-say">{reportSentence(report)}</p>
      {report?.needs_you?.length ? (
        <PiCard label="需要你">
          <ul className="onboarding-lines plain">{report.needs_you.map(item => <li key={item.ref}><span>{item.summary}</span></li>)}</ul>
        </PiCard>
      ) : null}
      {report?.triaging ? <p className="onboarding-note">还有 {report.triaging} 段对话在分拣，好了我会放进待我处理。</p> : null}
      <ErrorLine error={error} />
      <Actions><button className="btn btn-primary" onClick={onFinish} type="button">去待我处理</button></Actions>
    </PiSay>
  );
}
