import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Save, X } from 'lucide-react';
import { useI18n } from '../../i18n/context.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { CREATABLE_KINDS, FREQUENCIES, GOAL_MAX, RECURRING_TITLE_MAX, WEEKDAYS, validateScheduleForm } from '../automationsModel.js';
import '../Automations.css';

/**
 * 新建/编辑定时任务。kind 只有两种可建：定时执行已有 Issue（只要 Issue + 时间），
 * 周期任务（项目 + 标题 + 目标 + 频率）。lockKind 用于从 Issue 详情或待办进入时固定类型。
 */
export default function ScheduleEditor({ editor, onCancel, onChange, onSave, projects = [], submitting = false }) {
  const { t } = useI18n();
  const nodesById = useProjectNodes();
  const form = editor.form;
  const creating = editor.mode === 'create';
  const update = (key, value) => onChange({ ...form, [key]: value });
  const invalid = validateScheduleForm(form, editor.mode);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = event => { if (event.key === 'Escape') onCancel(); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener('keydown', closeOnEscape); };
  }, [onCancel]);

  return createPortal(<div className="automation-editor-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onCancel(); }} role="presentation">
    <section aria-label={t('schedules.editorLabel')} aria-modal="true" className="automation-editor" role="dialog">
      <header>
        <div>
          <span className="ds-mono-label">{creating ? 'NEW SCHEDULE' : 'EDIT SCHEDULE'}</span>
          <h2>{editor.title || (creating ? t('schedules.createTitle') : t('schedules.editTitle'))}</h2>
          <p>{editor.fromTodo ? t('schedules.fromTodoIntro') : t(`schedules.kindHint.${form.kind}`)}</p>
        </div>
        <button aria-label={t('schedules.closeEditor')} onClick={onCancel} type="button"><X size={16} /></button>
      </header>
      <div className="automation-editor-body">
        {creating && !editor.lockKind ? <div aria-label={t('schedules.field.kind')} className="schedule-kind-tabs" role="tablist">
          {CREATABLE_KINDS.map(kind => <button aria-selected={form.kind === kind} key={kind} onClick={() => update('kind', kind)} role="tab" type="button">{t(`schedules.kind.${kind}`)}</button>)}
        </div> : null}
        <div className="automation-form-grid">
          {form.kind === 'issue_once' ? <IssueOnceFields creating={creating} editor={editor} form={form} t={t} update={update} /> : (
            <RecurringFields creating={creating} form={form} nodesById={nodesById} projects={projects} t={t} update={update} />
          )}
          <FormField hint={t('schedules.field.timezoneHint')} label={t('schedules.field.timezone')}>
            <input onChange={event => update('timezone', event.target.value)} placeholder="Asia/Shanghai" value={form.timezone} />
          </FormField>
          <FormField hint={t('schedules.field.nameHint')} label={t('schedules.field.name')}>
            <input onChange={event => update('name', event.target.value)} value={form.name} />
          </FormField>
        </div>
      </div>
      <footer>
        {invalid ? <span className="schedule-editor-invalid" role="status">{t(invalid)}</span> : null}
        <button className="btn btn-secondary" onClick={onCancel} type="button">{t('schedules.cancel')}</button>
        <button className="btn btn-primary" disabled={submitting || Boolean(invalid)} onClick={onSave} type="button"><Save size={14} />{submitting ? t('schedules.saving') : t('schedules.save')}</button>
      </footer>
    </section>
  </div>, document.body);
}

function IssueOnceFields({ creating, editor, form, t, update }) {
  return <>
    <FormField hint={t('schedules.field.issueHint')} label={t('schedules.field.issue')}>
      <input disabled={!creating || editor.lockIssue} inputMode="numeric" min="1" onChange={event => update('issue_id', event.target.value.replace(/\D/g, ''))} placeholder="123" value={form.issue_id} />
    </FormField>
    <FormField hint={t('schedules.field.runAtHint')} label={t('schedules.field.runAt')}>
      <input onChange={event => update('run_at', event.target.value)} type="datetime-local" value={form.run_at} />
    </FormField>
  </>;
}

function RecurringFields({ creating, form, nodesById, projects, t, update }) {
  return <>
    <FormField hint={t('schedules.field.projectHint')} label={t('schedules.field.project')}>
      <select disabled={!creating} onChange={event => update('project_id', event.target.value)} value={form.project_id}>
        <option value="">{t('schedules.pickProject')}</option>
        {projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}
      </select>
    </FormField>
    <FormField hint={t('schedules.field.titleHint')} label={t('schedules.field.title')}>
      <input maxLength={RECURRING_TITLE_MAX} onChange={event => update('title', event.target.value)} value={form.title} />
    </FormField>
    <FormField hint={t('schedules.field.goalHint')} label={t('schedules.field.goal')} wide>
      <textarea maxLength={GOAL_MAX} onChange={event => update('goal', event.target.value)} rows={5} value={form.goal} />
    </FormField>
    <FormField label={t('schedules.field.frequency')}>
      <select onChange={event => update('frequency', event.target.value)} value={form.frequency}>
        {FREQUENCIES.map(item => <option key={item} value={item}>{t(`schedules.freq.${item}`)}</option>)}
      </select>
    </FormField>
    {form.frequency === 'custom' ? <FormField hint={t('schedules.field.cronHint')} label={t('schedules.field.cron')}>
      <input onChange={event => update('expression', event.target.value)} placeholder="0 9 * * 1-5" value={form.expression} />
    </FormField> : form.frequency === 'hourly' ? <FormField label={t('schedules.field.minute')}>
      <input max="59" min="0" onChange={event => update('minute', event.target.value)} type="number" value={form.minute} />
    </FormField> : <FormField label={t('schedules.field.time')}>
      <input onChange={event => update('time', event.target.value)} type="time" value={form.time} />
    </FormField>}
    {form.frequency === 'weekly' ? <FormField label={t('schedules.field.weekday')}>
      <select onChange={event => update('weekday', event.target.value)} value={form.weekday}>
        {WEEKDAYS.map(day => <option key={day} value={String(day)}>{t(`schedules.weekday.${day}`)}</option>)}
      </select>
    </FormField> : null}
  </>;
}

function FormField({ children, hint = '', label, wide = false }) {
  return <label className={`automation-form-field ${wide ? 'wide' : ''}`}><span className="ds-mono-label">{label}</span>{children}<small>{hint}</small></label>;
}
