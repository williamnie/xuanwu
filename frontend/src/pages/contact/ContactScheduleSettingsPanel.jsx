import { BellRing, RotateCcw, Save, Send } from 'lucide-react';
import { PanelLoader } from '../../components/TurtleLoader';
import {
  CONTACT_CHANNELS, WEEKDAYS, dutyText, toggleWorkday,
} from './contactScheduleModel.js';
import { contactTargetKey, contactTargetLabel } from './contactTargets.js';
import { useContactSchedule } from './useContactSchedule.js';
import '../settings-styles/contact.css';

// TD-6 / TD-5 F10：设置 · 通知与外部连接里的「联系我、作息、简报」。一个保存按钮写两份设置；
// 本页已有通知设置的主按钮，这里统一 secondary（规范 0.3 单点强调）。
export default function ContactScheduleSettingsPanel() {
  const state = useContactSchedule();
  return <ContactScheduleSettingsView state={state} />;
}

export function ContactScheduleSettingsView({ state }) {
  if (state.loading && !state.saved) return <PanelLoader label="正在读取联系我与通知…" />;
  if (!state.saved) return <div className="settings-inline-error" role="alert">{state.error || '联系我与通知暂不可用'}</div>;
  const { form, update } = state;
  return (
    <form className="contact-settings-panel" onSubmit={state.save}>
      <header className="settings-product-header">
        <h3><BellRing size={15} /> 联系我与通知</h3>
        <span className="ds-mono-label">{state.view?.on_duty ? 'ON DUTY' : 'OFF DUTY'}</span>
      </header>
      <p className="contact-settings-notice">现有通知继续按原配置发送；选择主联系会话后，主动找你、提醒和简报统一发到这里。原会话回复与项目通知仍保留各自的接收位置。</p>
      {state.error ? <div className="settings-inline-error" role="alert">{state.error}</div> : null}

      <section className="contact-settings-section" aria-labelledby="contact-section-title">
        <span className="ds-mono-label" id="contact-section-title">CONTACT</span>
        <ContactTargetSettings state={state} />
        <div className="contact-settings-grid">
          <ContactLimit label="每日上限" hint="普通主动通知，按你的时区计自然日" min={1} max={1000}
            unlimited={form.dailyUnlimited} value={form.dailyLimit}
            onUnlimited={value => update('dailyUnlimited', value)} onValue={value => update('dailyLimit', value)} />
          <ContactLimit label="紧急次数" hint="同一会话每天的紧急次数，超出后按普通消息处理" min={0} max={50}
            unlimited={form.urgentUnlimited} value={form.urgentPerDay}
            onUnlimited={value => update('urgentUnlimited', value)} onValue={value => update('urgentPerDay', value)} />
        </div>
        <p className="contact-settings-status">每日上限不包含聊天回复、操作回执、定时提醒、简报和关键告警。</p>
        <div className="contact-settings-row">
          <Toggle checked={form.notifyPending} label="有新的待决事项时发汇总（同一事项不重复提醒）" onChange={value => update('notifyPending', value)} />
          <button className="btn btn-secondary" disabled={!state.saved.contact.channel || state.testing || state.dirty || state.saving || state.loading} onClick={state.sendTest} title={state.dirty ? '先保存再测试' : undefined} type="button">
            <Send size={14} />{state.testing ? '提交中…' : '发送测试'}
          </button>
        </div>
        <ContactBindingSettings state={state} />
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
          <Toggle checked={form.holdNotices} label="下班后普通主动通知先攒着（紧急的照发）" onChange={value => update('holdNotices', value)} />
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
        <Toggle checked={form.replaceDailyDigest} label="启用简报时，主联系会话里的项目日报由简报替代" onChange={value => update('replaceDailyDigest', value)} />
        <p className="contact-settings-status">只在工作日发；到点 3 小时内没发出就不补发。尚未选择主联系会话时不按点生成，可以在待我处理里手动生成。</p>
      </section>

      <section className="contact-settings-section" aria-labelledby="proactive-section-title">
        <span className="ds-mono-label" id="proactive-section-title">PROACTIVE</span>
        <Toggle checked={form.proactiveEnabled} label="让玄武主动看一眼：早晚报由玄武结合账本和对话写，事情等太久会提醒你" onChange={value => update('proactiveEnabled', value)} />
        <div className="contact-settings-grid">
          <Field hint="要你定的事等了多久才提醒" label="等多久（分钟）">
            <input className="form-control" disabled={!form.proactiveEnabled} max={1440} min={10} onChange={event => update('proactiveWaitMinutes', event.target.value)} type="number" value={form.proactiveWaitMinutes} />
          </Field>
          <ContactLimit label="每天最多（次）" hint="0 表示不因等待提醒" min={0} max={100} disabled={!form.proactiveEnabled}
            unlimited={form.proactiveDailyUnlimited} value={form.proactiveEventDailyLimit}
            onUnlimited={value => update('proactiveDailyUnlimited', value)} onValue={value => update('proactiveEventDailyLimit', value)} />
          <ContactLimit label="至少间隔（分钟）" hint="不限或 0 表示没有间隔" min={0} max={720} disabled={!form.proactiveEnabled}
            unlimited={form.proactiveGapUnlimited} value={form.proactiveEventMinGap}
            onUnlimited={value => update('proactiveGapUnlimited', value)} onValue={value => update('proactiveEventMinGap', value)} />
          <BriefClock checked={form.proactiveMiddayEnabled} label="午间" onChecked={value => update('proactiveMiddayEnabled', value)} onTime={value => update('proactiveMiddayAt', value)} time={form.proactiveMiddayAt} />
        </div>
        <p className="contact-settings-status">这些只决定玄武多久看一眼；看过觉得不值得打扰就不说，说出来的话仍受上面的每日上限和下班安排约束。</p>
      </section>

      <div className="contact-settings-save">
        <span>{state.dirty ? '有未保存的修改' : '已保存'}</span>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} onClick={state.reset} type="button"><RotateCcw size={14} />放弃修改</button>
        <button className="btn btn-secondary" disabled={!state.dirty || state.saving} type="submit"><Save size={14} />{state.saving ? '保存中…' : '保存'}</button>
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
      <Field hint="请选择你本人的联系会话；默认目标也可能是群，选择前请核对。选择后需保存才生效。" label="主联系会话">
        <select className="form-control" disabled={state.saving || state.bindingBusy || state.loading} onChange={event => {
          const candidate = candidates.find(item => item.key === event.target.value);
          state.updateTarget(candidate?.channel || '', candidate?.chatId || '');
        }} value={selected}>
          <option value="">仅保留现有通知（主联系会话待选择）</option>
          {candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.label}（已有默认会话）</option>)}
          {custom ? <option value={selected}>{contactTargetLabel(form.channel, form.chatId)}（已指定会话）</option> : null}
        </select>
      </Field>
      {state.candidatesLoading ? <p className="contact-settings-status">正在读取已接入平台的默认会话…</p> : null}
      {state.candidateNotices.map(notice => <p className="contact-settings-status" key={notice}>{notice}</p>)}
      <details className="contact-manual-target">
        <summary>手动指定会话</summary>
        <div className="contact-settings-grid">
          <Field label="平台">
            <select className="form-control" disabled={state.saving || state.bindingBusy || state.loading} onChange={event => state.update('channel', event.target.value)} value={form.channel}>
              {CONTACT_CHANNELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <Field hint="填写你与机器人的会话 ID；用户 ID 不是会话 ID。" label="会话 ID">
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
      <span className="ds-mono-label">文本审批</span>
      <p className="contact-settings-status">{bound
        ? '本人已绑定。在主联系会话里回复「批准 编号」或「驳回 编号」可处理待决事项。'
        : '尚未绑定本人。保存主联系会话即可接收通知；完成本人绑定后才开启文字审批，也可继续通过原有卡片或网页处理。'}</p>
      {!bound ? <div className="contact-settings-row">
        <button className="btn btn-secondary" disabled={disabled} onClick={state.createBinding} type="button">{state.bindingBusy ? '生成中…' : '绑定本人'}</button>
        <button className="btn btn-secondary" disabled={disabled} onClick={state.refreshBinding} type="button">刷新绑定状态</button>
      </div> : null}
      {!bound && binding && sameTarget ? <div className="contact-binding-command">
        <p className="contact-settings-status">请由你本人在选中的会话里发送以下一次性指令，发送后刷新绑定状态；不要转发给其他人。</p>
        <code>{binding.command}</code>
        <p className="contact-settings-status">有效期至 {new Date(binding.expires_at).toLocaleString()}。重新生成后，旧指令失效。</p>
      </div> : null}
      {state.dirty ? <p className="contact-settings-status">先保存修改，再绑定本人或发送测试。</p> : null}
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
      <input aria-label={`${label}时间`} className="form-control" disabled={!checked} onChange={event => onTime(event.target.value)} type="time" value={time} />
    </div>
  );
}

function ContactLimit({ label, hint, min, max, unlimited, value, onUnlimited, onValue, disabled = false }) {
  return (
    <div className="contact-field">
      <label className="contact-toggle">
        <span className="ds-mono-label">{label}</span>
        <input aria-label={`${label}不限`} checked={unlimited} disabled={disabled} onChange={event => onUnlimited(event.target.checked)} type="checkbox" />
        <span>不限</span>
      </label>
      <input aria-label={label} className="form-control" disabled={disabled || unlimited} max={max} min={min}
        onChange={event => onValue(event.target.value)} type="number" value={value} />
      <small>{hint}</small>
    </div>
  );
}
