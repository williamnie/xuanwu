import { BellRing, RotateCcw, Save, Send } from 'lucide-react';
import { PanelLoader } from '../../components/TurtleLoader';
import {
  CONTACT_CHANNELS, WEEKDAYS, dutyText, toggleWorkday,
} from './contactScheduleModel.js';
import { contactTargetKey, contactTargetLabel } from './contactTargets.js';
import { useContactSchedule } from './useContactSchedule.js';
import '../settings-styles/contact.css';
import { tx } from '../../i18n/tx.js';

// TD-6 / TD-5 F10：设置 · 通知与外部连接里的「联系我、作息、简报」。一个保存按钮写两份设置；
// 本页已有通知设置的主按钮，这里统一 secondary（规范 0.3 单点强调）。
export default function ContactScheduleSettingsPanel() {
  const state = useContactSchedule();
  return <ContactScheduleSettingsView state={state} />;
}

export function ContactScheduleSettingsView({ state }) {
  if (state.loading && !state.saved) return <PanelLoader label={tx('s.contact.ContactScheduleSettingsPanel.1')} />;
  if (!state.saved) return <div className="settings-inline-error" role="alert">{state.error || tx('s.contact.ContactScheduleSettingsPanel.2')}</div>;
  const { form, update } = state;
  return (
    <form className="contact-settings-panel" onSubmit={state.save}>
      <header className="settings-product-header">
        <h3><BellRing size={15} /> {tx('s.contact.ContactScheduleSettingsPanel.3')}</h3>
        <span className="ds-mono-label">{state.view?.on_duty ? 'ON DUTY' : 'OFF DUTY'}</span>
      </header>
      <p className="contact-settings-notice">{tx('s.contact.ContactScheduleSettingsPanel.4')}</p>
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}

      <section className="contact-settings-section" aria-labelledby="contact-section-title">
        <span className="ds-mono-label" id="contact-section-title">CONTACT</span>
        <ContactTargetSettings state={state} />
        <div className="contact-settings-grid">
          <ContactLimit label={tx('s.contact.ContactScheduleSettingsPanel.5')} hint={tx('s.contact.ContactScheduleSettingsPanel.6')} min={1} max={1000}
            unlimited={form.dailyUnlimited} value={form.dailyLimit}
            onUnlimited={value => update('dailyUnlimited', value)} onValue={value => update('dailyLimit', value)} />
          <ContactLimit label={tx('s.contact.ContactScheduleSettingsPanel.7')} hint={tx('s.contact.ContactScheduleSettingsPanel.8')} min={0} max={50}
            unlimited={form.urgentUnlimited} value={form.urgentPerDay}
            onUnlimited={value => update('urgentUnlimited', value)} onValue={value => update('urgentPerDay', value)} />
        </div>
        <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.9')}</p>
        <div className="contact-settings-row">
          <Toggle checked={form.notifyPending} label={tx('s.contact.ContactScheduleSettingsPanel.10')} onChange={value => update('notifyPending', value)} />
          <button className="btn btn-secondary" disabled={!state.saved.contact.channel || state.testing || state.dirty || state.saving || state.loading} onClick={state.sendTest} title={state.dirty ? tx('s.contact.ContactScheduleSettingsPanel.11') : undefined} type="button">
            <Send size={14} />{state.testing ? tx('s.contact.ContactScheduleSettingsPanel.12') : tx('s.contact.ContactScheduleSettingsPanel.13')}
          </button>
        </div>
        <ContactBindingSettings state={state} />
      </section>

      <section className="contact-settings-section" aria-labelledby="schedule-section-title">
        <span className="ds-mono-label" id="schedule-section-title">SCHEDULE</span>
        <div className="contact-settings-grid">
          <Field hint={tx('s.contact.ContactScheduleSettingsPanel.14')} label={tx('s.contact.ContactScheduleSettingsPanel.15')}>
            <input className="form-control" onChange={event => update('timezone', event.target.value)} value={form.timezone} />
          </Field>
          <Field hint={tx('s.contact.ContactScheduleSettingsPanel.16')} label={tx('s.contact.ContactScheduleSettingsPanel.17')}>
            <input className="form-control" onChange={event => update('workStart', event.target.value)} type="time" value={form.workStart} />
          </Field>
          <Field label={tx('s.contact.ContactScheduleSettingsPanel.18')}>
            <input className="form-control" onChange={event => update('workEnd', event.target.value)} type="time" value={form.workEnd} />
          </Field>
        </div>
        <fieldset className="contact-weekdays">
          <legend className="ds-mono-label">WORKDAYS</legend>
          {WEEKDAYS.map(([day, label]) => (
            <label key={day}>
              <input checked={form.workdays.includes(day)} onChange={() => update('workdays', toggleWorkday(form.workdays, day))} type="checkbox" />
              <span>{tx('s.contact.ContactScheduleSettingsPanel.19')}{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="contact-settings-toggles">
          <Toggle checked={form.holdNotices} label={tx('s.contact.ContactScheduleSettingsPanel.20')} onChange={value => update('holdNotices', value)} />
          <Toggle checked={form.holdPendingDigest} label={tx('s.contact.ContactScheduleSettingsPanel.21')} onChange={value => update('holdPendingDigest', value)} />
        </div>
        <p className="contact-settings-status">{dutyText(state.view)}</p>
      </section>

      <section className="contact-settings-section" aria-labelledby="briefs-section-title">
        <span className="ds-mono-label" id="briefs-section-title">BRIEFS</span>
        <div className="contact-settings-grid">
          <BriefClock checked={form.morningEnabled} label={tx('s.contact.ContactScheduleSettingsPanel.22')} onChecked={value => update('morningEnabled', value)} onTime={value => update('morningBrief', value)} time={form.morningBrief} />
          <BriefClock checked={form.eveningEnabled} label={tx('s.contact.ContactScheduleSettingsPanel.23')} onChecked={value => update('eveningEnabled', value)} onTime={value => update('eveningBrief', value)} time={form.eveningBrief} />
        </div>
        <Toggle checked={form.replaceDailyDigest} label={tx('s.contact.ContactScheduleSettingsPanel.24')} onChange={value => update('replaceDailyDigest', value)} />
        <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.25')}</p>
      </section>

      <section className="contact-settings-section" aria-labelledby="proactive-section-title">
        <span className="ds-mono-label" id="proactive-section-title">PROACTIVE</span>
        <Toggle checked={form.proactiveEnabled} label={tx('s.contact.ContactScheduleSettingsPanel.26')} onChange={value => update('proactiveEnabled', value)} />
        <div className="contact-settings-grid">
          <Field hint={tx('s.contact.ContactScheduleSettingsPanel.27')} label={tx('s.contact.ContactScheduleSettingsPanel.28')}>
            <input className="form-control" disabled={!form.proactiveEnabled} max={1440} min={10} onChange={event => update('proactiveWaitMinutes', event.target.value)} type="number" value={form.proactiveWaitMinutes} />
          </Field>
          <ContactLimit label={tx('s.contact.ContactScheduleSettingsPanel.29')} hint={tx('s.contact.ContactScheduleSettingsPanel.30')} min={0} max={100} disabled={!form.proactiveEnabled}
            unlimited={form.proactiveDailyUnlimited} value={form.proactiveEventDailyLimit}
            onUnlimited={value => update('proactiveDailyUnlimited', value)} onValue={value => update('proactiveEventDailyLimit', value)} />
          <ContactLimit label={tx('s.contact.ContactScheduleSettingsPanel.31')} hint={tx('s.contact.ContactScheduleSettingsPanel.32')} min={0} max={720} disabled={!form.proactiveEnabled}
            unlimited={form.proactiveGapUnlimited} value={form.proactiveEventMinGap}
            onUnlimited={value => update('proactiveGapUnlimited', value)} onValue={value => update('proactiveEventMinGap', value)} />
          <BriefClock checked={form.proactiveMiddayEnabled} label={tx('s.contact.ContactScheduleSettingsPanel.33')} onChecked={value => update('proactiveMiddayEnabled', value)} onTime={value => update('proactiveMiddayAt', value)} time={form.proactiveMiddayAt} />
        </div>
        <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.34')}</p>
      </section>

      <div className="contact-settings-save">
        <span>{state.dirty ? tx('s.contact.ContactScheduleSettingsPanel.35') : tx('s.contact.ContactScheduleSettingsPanel.36')}</span>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} onClick={state.reset} type="button"><RotateCcw size={14} />{tx('s.contact.ContactScheduleSettingsPanel.37')}</button>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} type="submit"><Save size={14} />{state.saving ? tx('s.contact.ContactScheduleSettingsPanel.38') : tx('s.contact.ContactScheduleSettingsPanel.39')}</button>
      </div>
    </form>
  );
}

function ContactTargetSettings({ state }) {
  const { candidates, form } = state;
  const selected = contactTargetKey(form.channel, form.chatId);
  const custom = selected && !candidates.some(candidate => candidate.key === selected);
  return (
    <div className="contact-target-settings">
      <Field hint={tx('s.contact.ContactScheduleSettingsPanel.40')} label={tx('s.contact.ContactScheduleSettingsPanel.41')}>
        <select className="form-control" disabled={state.saving || state.bindingBusy || state.loading} onChange={event => {
          const candidate = candidates.find(item => item.key === event.target.value);
          state.updateTarget(candidate?.channel || '', candidate?.chatId || '');
        }} value={selected}>
          <option value="">{tx('s.contact.ContactScheduleSettingsPanel.42')}</option>
          {candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.label}{tx('s.contact.ContactScheduleSettingsPanel.43')}</option>)}
          {custom ? <option value={selected}>{contactTargetLabel(form.channel, form.chatId)}{tx('s.contact.ContactScheduleSettingsPanel.44')}</option> : null}
        </select>
      </Field>
      {state.candidatesLoading ? <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.45')}</p> : null}
      {state.candidateNotices.map(notice => <p className="contact-settings-status" key={notice}>{notice}</p>)}
      <details className="contact-manual-target">
        <summary>{tx('s.contact.ContactScheduleSettingsPanel.46')}</summary>
        <div className="contact-settings-grid">
          <Field label={tx('s.contact.ContactScheduleSettingsPanel.47')}>
            <select className="form-control" disabled={state.saving || state.bindingBusy || state.loading} onChange={event => state.update('channel', event.target.value)} value={form.channel}>
              {CONTACT_CHANNELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <Field hint={tx('s.contact.ContactScheduleSettingsPanel.48')} label={tx('s.contact.ContactScheduleSettingsPanel.49')}>
            <input className="form-control" disabled={!form.channel || state.saving || state.bindingBusy || state.loading} onChange={event => state.update('chatId', event.target.value)} value={form.chatId} />
          </Field>
        </div>
      </details>
    </div>
  );
}

function ContactBindingSettings({ state }) {
  const { binding, form, saved } = state;
  const sameTarget = form.channel === saved.contact.channel && form.chatId.trim() === saved.contact.chat_id;
  const bound = sameTarget && Boolean(saved.contact.user_id);
  const disabled = !saved.contact.channel || state.dirty || state.saving || state.loading || state.bindingBusy;
  return (
    <div className="contact-binding" aria-live="polite">
      <span className="ds-mono-label">{tx('s.contact.ContactScheduleSettingsPanel.50')}</span>
      <p className="contact-settings-status">{bound
        ? tx('s.contact.ContactScheduleSettingsPanel.51')
        : tx('s.contact.ContactScheduleSettingsPanel.52')}</p>
      {!bound ? <div className="contact-settings-row">
        <button className="btn btn-secondary" disabled={disabled} onClick={state.createBinding} type="button">{state.bindingBusy ? tx('s.contact.ContactScheduleSettingsPanel.53') : tx('s.contact.ContactScheduleSettingsPanel.54')}</button>
        <button className="btn btn-secondary" disabled={disabled} onClick={state.refreshBinding} type="button">{tx('s.contact.ContactScheduleSettingsPanel.55')}</button>
      </div> : null}
      {!bound && binding && sameTarget ? <div className="contact-binding-command">
        <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.56')}</p>
        <code>{binding.command}</code>
        <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.57')} {new Date(binding.expires_at).toLocaleString()}{tx('s.contact.ContactScheduleSettingsPanel.58')}</p>
      </div> : null}
      {state.dirty ? <p className="contact-settings-status">{tx('s.contact.ContactScheduleSettingsPanel.59')}</p> : null}
    </div>
  );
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
      <input aria-label={tx('s.contact.ContactScheduleSettingsPanel.60', { label })} className="form-control" disabled={!checked} onChange={event => onTime(event.target.value)} type="time" value={time} />
    </div>
  );
}

function ContactLimit({ label, hint, min, max, unlimited, value, onUnlimited, onValue, disabled = false }) {
  return (
    <div className="contact-field">
      <label className="contact-toggle">
        <span className="ds-mono-label">{label}</span>
        <input aria-label={tx('s.contact.ContactScheduleSettingsPanel.61', { label })} checked={unlimited} disabled={disabled} onChange={event => onUnlimited(event.target.checked)} type="checkbox" />
        <span>{tx('s.contact.ContactScheduleSettingsPanel.62')}</span>
      </label>
      <input aria-label={label} className="form-control" disabled={disabled || unlimited} max={max} min={min}
        onChange={event => onValue(event.target.value)} type="number" value={value} />
      <small>{hint}</small>
    </div>
  );
}
