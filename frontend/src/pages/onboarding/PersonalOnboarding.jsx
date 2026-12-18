import { ArrowRight, Languages, Moon, Send, Sun } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import BrandMark from '../../components/BrandMark.jsx';
import { readFirstDeliveryConnectionTest } from '../../utils/firstDeliveryConnection.js';
import OnboardingSupervisorConnection from '../command-center/OnboardingSupervisorConnection.jsx';
import OnboardingKnowStep from './OnboardingKnowStep.jsx';
import OnboardingMessagesStep from './OnboardingMessagesStep.jsx';
import OnboardingToolsStep from './OnboardingToolsStep.jsx';
import { OnboardingBoundariesStep, OnboardingContactStep, OnboardingReportStep } from './OnboardingSetupSteps.jsx';
import { doneCount, ONBOARDING_STEPS, stepStatus } from './onboardingModel.js';
import { MeSay, PiSay, Working } from './onboardingParts.jsx';
import './PersonalOnboarding.css';
import { useI18n } from '../../i18n/context.js';
import { tx } from '../../i18n/tx.js';

const PROFILE_POLL_MS = 3000;

// 首次打开：一屏接上模型，其余由 Pi 在对话里带着做（docs/design/personal-agent-experience.md 第 4 节）。
export default function PersonalOnboarding({ checkSavedConnection, initialView, onExit, theme, toggleTheme }) {
  const [view, setView] = useState(initialView);
  const [model, setModel] = useState({ checking: true, ok: false });
  const [active, setActive] = useState(initialView.current_step || 'report');
  const [talk, setTalk] = useState([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    let alive = true;
    checkSavedConnection().then(result => { if (alive) setModel({ checking: false, ok: result?.ok === true }); });
    return () => { alive = false; };
  }, [checkSavedConnection]);

  // 名片在后台批量起草：跑着的时候轮询进度。
  useEffect(() => {
    if (!view.profiles?.running) return undefined;
    const timer = setTimeout(() => { onboardingApi.get({ fresh: true }).then(setView).catch(() => {}); }, PROFILE_POLL_MS);
    return () => clearTimeout(timer);
  }, [view]);

  const setStep = useCallback(async (step, status) => {
    const next = await onboardingApi.setStep(step, status);
    setView(next);
    if (status !== 'pending') setActive(next.current_step || 'report');
    return next;
  }, []);

  const acceptView = useCallback(next => {
    setView(current => {
      const resolved = typeof next === 'function' ? next(current) : next;
      if (resolved.current_step !== current.current_step) setActive(resolved.current_step || 'report');
      return resolved;
    });
  }, []);

  const send = async event => {
    event.preventDefault();
    const said = text.trim();
    if (!said || sending) return;
    setSending(true);
    setText('');
    const entry = { id: crypto.randomUUID(), me: said, pi: '', memory: null, undone: false };
    setTalk(current => [...current, entry]);
    try {
      const result = await onboardingApi.say(said);
      setTalk(current => current.map(item => item.id === entry.id ? { ...item, pi: result.reply, memory: result.memory } : item));
      if (result.action === 'goto_step' && result.step) {
        if (stepStatus(view, result.step) !== 'pending') await setStep(result.step, 'pending');
        setActive(result.step);
      }
      if (result.action === 'skip_step' && result.step) await setStep(result.step, 'skipped');
    } catch (err) {
      setTalk(current => current.map(item => item.id === entry.id ? { ...item, pi: err.message || tx('s.onboarding.PersonalOnboarding.1') } : item));
    } finally {
      setSending(false);
    }
  };

  const undo = async item => {
    await piMemoryApi.forget(item.memory.id).catch(() => null);
    setTalk(current => current.map(entry => entry.id === item.id ? { ...entry, undone: true } : entry));
  };

  const dismiss = async () => {
    await onboardingApi.dismiss(true).catch(() => null);
    onExit('inbox');
  };

  const finish = async () => {
    await setStep('report', 'done').catch(() => null);
    onExit('inbox');
  };

  const allDone = view.phase === 'done';
  return (
    <div className="onboarding-page-shell personal-onboarding">
      <header className="onboarding-page-topbar">
        <div>
          <BrandMark state="guarding" />
          <div className="onboarding-page-actions">
            <span>{tx('s.onboarding.PersonalOnboarding.2')}</span>
            <LanguageSwitch />
            <button aria-label={theme === 'dark' ? tx('s.onboarding.PersonalOnboarding.3') : tx('s.onboarding.PersonalOnboarding.4')} onClick={toggleTheme} title={tx('s.onboarding.PersonalOnboarding.5')} type="button">
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <button className="onboarding-page-skip" onClick={allDone ? () => onExit('inbox') : dismiss} type="button">{allDone ? tx('s.onboarding.PersonalOnboarding.6') : tx('s.onboarding.PersonalOnboarding.7')} <ArrowRight size={13} /></button>
          </div>
        </div>
      </header>

      {model.checking ? <main className="personal-onboarding-center"><Working>{tx('s.onboarding.PersonalOnboarding.8')}</Working></main> : !model.ok ? (
        <main className="personal-onboarding-center">
          <section className="personal-onboarding-model" aria-labelledby="personal-onboarding-model-title">
            <span className="onboarding-label">{tx('s.onboarding.PersonalOnboarding.9')}</span>
            <h1 id="personal-onboarding-model-title">{tx('s.onboarding.PersonalOnboarding.10')}</h1>
            <p>{tx('s.onboarding.PersonalOnboarding.11')}</p>
            <OnboardingSupervisorConnection onComplete={async () => {
              const result = readFirstDeliveryConnectionTest();
              checkSavedConnection.remember?.(result);
              setModel({ checking: false, ok: result?.ok !== false });
            }} />
          </section>
        </main>
      ) : (
        <div className="personal-onboarding-layout">
          <aside aria-label={tx('s.onboarding.PersonalOnboarding.12')} className="personal-onboarding-rail">
            <span className="onboarding-label">{tx('onboarding.page.progress', { done: doneCount(view), total: ONBOARDING_STEPS.length })}</span>
            {ONBOARDING_STEPS.map(step => {
              const status = stepStatus(view, step.id);
              return (
                <button aria-current={active === step.id ? 'step' : undefined} className={`personal-onboarding-step ${status}${active === step.id ? ' active' : ''}`} key={step.id} onClick={() => setActive(step.id)} type="button">
                  <span aria-hidden="true" className="status-dot personal-onboarding-dot" />{step.label}
                  {status === 'skipped' ? <small>{tx('s.onboarding.PersonalOnboarding.14')}</small> : null}
                </button>
              );
            })}
            <p className="onboarding-note">{tx('s.onboarding.PersonalOnboarding.15')}</p>
          </aside>
          <main className="personal-onboarding-main">
            <div className="personal-onboarding-thread">
              {ONBOARDING_STEPS.slice(0, ONBOARDING_STEPS.findIndex(step => step.id === active) + 1).map(step => (
                <StepView active={active === step.id} key={step.id} onDone={() => setStep(step.id, 'done')} onExit={onExit} onFinish={finish} onRedo={() => setStep(step.id, 'pending')} onSkip={() => setStep(step.id, 'skipped')} onTalk={() => inputRef.current?.focus()} onView={acceptView} step={step.id} view={view} />
              ))}
              {talk.map(item => (
                <div className="personal-onboarding-talk" key={item.id}>
                  <MeSay>{item.me}</MeSay>
                  <PiSay>
                    {item.pi ? <p className="onboarding-say">{item.pi}</p> : <Working>{tx('s.onboarding.PersonalOnboarding.16')}</Working>}
                    {item.memory ? (
                      <p className="onboarding-note">
                        {item.undone ? tx('s.onboarding.PersonalOnboarding.17', { content: item.memory.content }) : <>{tx('onboarding.page.remembered', { content: item.memory.content })} <button className="onboarding-link" onClick={() => undo(item)} type="button">{tx('s.onboarding.PersonalOnboarding.19')}</button></>}
                      </p>
                    ) : null}
                  </PiSay>
                </div>
              ))}
            </div>
            <form className="personal-onboarding-composer" onSubmit={send}>
              <label>
                <span className="onboarding-label">{tx('s.onboarding.PersonalOnboarding.20')}</span>
                <input maxLength={500} onChange={event => setText(event.target.value)} placeholder={tx('s.onboarding.PersonalOnboarding.21')} ref={inputRef} value={text} />
              </label>
              <button aria-label={tx('s.onboarding.PersonalOnboarding.22')} className="btn btn-secondary" disabled={!text.trim() || sending} type="submit"><Send size={14} /></button>
            </form>
          </main>
        </div>
      )}
    </div>
  );
}

function StepView({ active, onDone, onExit, onFinish, onRedo, onSkip, onTalk, onView, step, view }) {
  const status = stepStatus(view, step);
  const done = status === 'done';
  if (!active && status === 'skipped') return <PiSay muted><p className="onboarding-say">{tx('onboarding.page.skippedStep', { step: ONBOARDING_STEPS.find(item => item.id === step)?.label || '' })}</p></PiSay>;
  const body = {
    tools: <OnboardingToolsStep done={done} onDone={onDone} onSkip={onSkip} />,
    know: <OnboardingKnowStep onSkip={onSkip} onTalk={onTalk} onView={onView} view={view} />,
    messages: <OnboardingMessagesStep done={done} onDone={onDone} onSkip={onSkip} />,
    contact: <OnboardingContactStep done={done} onDone={onDone} onOpenSettings={section => onExit('settings', section)} />,
    boundaries: <OnboardingBoundariesStep done={done} onDone={onDone} />,
    report: <OnboardingReportStep onFinish={onFinish} />,
  }[step];
  return (
    <section aria-label={ONBOARDING_STEPS.find(item => item.id === step)?.label} className="personal-onboarding-section">
      {body}
      {active && status !== 'pending' && step !== 'report' ? (
        <p className="onboarding-note">{status === 'done' ? tx('onboarding.page.stepDone') : tx('onboarding.page.stepSkipped')} <button className="onboarding-link" onClick={onRedo} type="button">{tx('s.onboarding.PersonalOnboarding.27')}</button></p>
      ) : null}
    </section>
  );
}

// 首次打开就在上手页，语言开关得在这里就能找到，不用先进设置。
function LanguageSwitch() {
  const { changeLanguage, language } = useI18n();
  const next = language === 'en-US' ? 'zh-CN' : 'en-US';
  return (
    <button aria-label={tx('onboarding.page.language')} onClick={() => changeLanguage(next).catch(() => {})} title={tx('onboarding.page.language')} type="button">
      <Languages aria-hidden="true" size={14} />{next === 'en-US' ? 'English' : '中文'}
    </button>
  );
}
