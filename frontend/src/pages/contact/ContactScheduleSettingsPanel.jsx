import { useCallback, useEffect, useState } from 'react';
import { BellRing, RotateCcw, Save, Send } from 'lucide-react';
import { contactApi } from '../../api/contact.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { message } from '../../store/toastStore';
import {
  CONTACT_CHANNELS, WEEKDAYS, contactPayload, dutyText, formFromServer, schedulePayload, toggleWorkday, validateForm,
} from './contactScheduleModel.js';

// TD-6 / TD-5 F10：设置 · 通知与外部连接里的「联系我、作息、简报」。一个保存按钮写两份设置；
// 本页已有通知设置的主按钮，这里统一 secondary（规范 0.3 单点强调）。
export default function ContactScheduleSettingsPanel() {
  const state = useContactSchedule();
  if (state.loading && !state.saved) return <PanelLoader label="正在读取联系我与作息…" />;
  if (!state.saved) return <div className="settings-inline-error" role="alert">{state.error || '联系我与作息暂不可用'}</div>;
  const { form, update } = state;
  return (
    <form className="contact-settings-panel" onSubmit={state.save}>
      <header className="settings-product-header">
        <h3><BellRing size={15} /> 联系我与作息</h3>
        <span className="ds-mono-label">{state.view?.on_duty ? 'ON DUTY' : 'OFF DUTY'}</span>
      </header>
      <p className="contact-settings-notice">玄武经这个渠道主动找你：等你决定的事、Pi 要你拍板的话、早晚报。在这个会话里回「批准 12」「驳回 12」「批准 12 以后自动」就能直接处理；其他会话里的同样文字不算指令。</p>
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}

      <section className="contact-settings-section" aria-labelledby="contact-section-title">
        <span className="ds-mono-label" id="contact-section-title">CONTACT</span>
        <div className="contact-settings-grid">
          <Field label="渠道">
            <select className="form-control" onChange={event => update('channel', event.target.value)} value={form.channel}>
              {CONTACT_CHANNELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <Field hint="你和机器人单聊的会话 ID" label="会话 ID">
            <input className="form-control" disabled={!form.channel} onChange={event => update('chatId', event.target.value)} value={form.chatId} />
          </Field>
          <Field hint="飞书填 open_id，Telegram 填数字 user id" label="你的用户 ID">
            <input className="form-control" disabled={!form.channel} onChange={event => update('userId', event.target.value)} value={form.userId} />
          </Field>
          <Field hint="按你的时区计自然日" label="每日上限">
            <input className="form-control" max={1000} min={1} onChange={event => update('dailyLimit', event.target.value)} type="number" value={form.dailyLimit} />
          </Field>
          <Field hint="同一会话每天，超出按非紧急" label="紧急次数">
            <input className="form-control" max={50} min={0} onChange={event => update('urgentPerDay', event.target.value)} type="number" value={form.urgentPerDay} />
          </Field>
        </div>
        <div className="contact-settings-row">
          <Toggle checked={form.notifyPending} label="有新的待决事项时发汇总（带编号）" onChange={value => update('notifyPending', value)} />
          <button className="btn btn-secondary" disabled={!state.saved.contact.channel || state.testing || state.dirty} onClick={state.sendTest} title={state.dirty ? '先保存再测试' : undefined} type="button">
            <Send size={14} />{state.testing ? '发送中…' : '发一条测试消息'}
          </button>
        </div>
      </section>

      <section className="contact-settings-section" aria-labelledby="schedule-section-title">
        <span className="ds-mono-label" id="schedule-section-title">SCHEDULE</span>
        <div className="contact-settings-grid">
          <Field hint="IANA 时区，如 Asia/Shanghai" label="时区">
            <input className="form-control" onChange={event => update('timezone', event.target.value)} value={form.timezone} />
          </Field>
          <Field hint="早于上班时间表示跨午夜" label="上班">
            <input className="form-control" onChange={event => update('workStart', event.target.value)} type="time" value={form.workStart} />
          </Field>
          <Field label="下班">
            <input className="form-control" onChange={event => update('workEnd', event.target.value)} type="time" value={form.workEnd} />
          </Field>
        </div>
        <fieldset className="contact-weekdays">
          <legend className="ds-mono-label">WORKDAYS</legend>
          {WEEKDAYS.map(([day, label]) => (
            <label key={day}>
              <input checked={form.workdays.includes(day)} onChange={() => update('workdays', toggleWorkday(form.workdays, day))} type="checkbox" />
              <span>周{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="contact-settings-toggles">
          <Toggle checked={form.holdNotices} label="下班后 Pi 找你的话先攒着（紧急的照发）" onChange={value => update('holdNotices', value)} />
          <Toggle checked={form.holdPendingDigest} label="下班后待决汇总先攒着，上班或早报时告诉你" onChange={value => update('holdPendingDigest', value)} />
        </div>
        <p className="contact-settings-status">{dutyText(state.view)}</p>
      </section>

      <section className="contact-settings-section" aria-labelledby="briefs-section-title">
        <span className="ds-mono-label" id="briefs-section-title">BRIEFS</span>
        <div className="contact-settings-grid">
          <BriefClock checked={form.morningEnabled} label="早报" onChecked={value => update('morningEnabled', value)} onTime={value => update('morningBrief', value)} time={form.morningBrief} />
          <BriefClock checked={form.eveningEnabled} label="晚报" onChecked={value => update('eveningEnabled', value)} onTime={value => update('eveningBrief', value)} time={form.eveningBrief} />
        </div>
        <Toggle checked={form.replaceDailyDigest} label="启用简报时，项目通知日报不再发到联系我渠道" onChange={value => update('replaceDailyDigest', value)} />
        <p className="contact-settings-status">只在工作日发；到点 3 小时内没发出就不补发。没有设置联系我渠道时不按点生成，可以在待我处理里手动生成。</p>
      </section>

      <div className="contact-settings-save">
        <span>{state.dirty ? '有未保存的修改' : '已保存'}</span>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} onClick={state.reset} type="button"><RotateCcw size={14} />放弃修改</button>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} type="submit"><Save size={14} />{state.saving ? '保存中…' : '保存'}</button>
      </div>
    </form>
  );
}

function useContactSchedule() {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const apply = useCallback((contact, scheduleView) => {
    setSaved({ contact, schedule: scheduleView.schedule });
    setView(scheduleView);
    setForm(formFromServer(contact, scheduleView.schedule));
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [contact, scheduleView] = await Promise.all([contactApi.getSettings(), contactApi.getSchedule()]);
      apply(contact.settings, scheduleView);
      setError('');
    } catch (loadError) {
      setError(loadError.message || '读取联系我与作息失败');
    } finally {
      setLoading(false);
    }
  }, [apply]);
  useEffect(() => { void load(); }, [load]);
  const pristine = saved ? formFromServer(saved.contact, saved.schedule) : null;
  const dirty = Boolean(form && pristine) && JSON.stringify(form) !== JSON.stringify(pristine);
  const save = async event => {
    event.preventDefault();
    if (!form || saving || !dirty) return;
    const invalid = validateForm(form);
    if (invalid) { setError(invalid); return; }
    setSaving(true);
    try {
      const contact = await contactApi.saveSettings(contactPayload(form));
      const scheduleView = await contactApi.saveSchedule(schedulePayload(form));
      apply(contact.settings, scheduleView);
      setError('');
      message.success('联系我与作息已保存');
    } catch (saveError) {
      setError(saveError.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };
  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await contactApi.sendTest();
      message.success(result?.status === 'sent' ? '测试消息已发出，去渠道里看看' : `测试消息没有发出：${result?.status || '未知'}`);
    } catch (testError) {
      message.error(testError.message || '测试消息发送失败');
    } finally {
      setTesting(false);
    }
  };
  return {
    dirty, error, form, loading, save, saved, saving, sendTest, testing, view,
    reset: () => { setForm(pristine); setError(''); },
    update: (field, value) => setForm(current => ({ ...current, [field]: value })),
  };
}

function Field({ children, hint, label }) {
  return (
    <label className="contact-field">
      <span className="ds-mono-label">{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function Toggle({ checked, label, onChange }) {
  return (
    <label className="contact-toggle">
      <input checked={checked} onChange={event => onChange(event.target.checked)} type="checkbox" />
      <span>{label}</span>
    </label>
  );
}

function BriefClock({ checked, label, onChecked, onTime, time }) {
  return (
    <div className="contact-field">
      <label className="contact-toggle">
        <input checked={checked} onChange={event => onChecked(event.target.checked)} type="checkbox" />
        <span className="ds-mono-label">{label}</span>
      </label>
      <input aria-label={`${label}时间`} className="form-control" disabled={!checked} onChange={event => onTime(event.target.value)} type="time" value={time} />
    </div>
  );
}
