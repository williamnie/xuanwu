import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Bell, CalendarClock, CheckCircle2, ChevronRight, CirclePause, Clock3, FileClock, FolderGit2,
  ListChecks, Pencil, Play, Plus, RefreshCw, Repeat, Search, Trash2
} from 'lucide-react';
import { AUTOMATION_DRAFT_INTENT, clearNavigationIntent, peekNavigationIntent } from './navigationIntent.js';
import { schedulesApi } from '../api/schedules.js';
import { eventsApi } from '../api/events.js';
import { useI18n } from '../i18n/context.js';
import { selectProjects, selectRefreshData, useDataStore } from '../store/dataStore.js';
import { useProjectNodes } from '../store/useProjectNodes.js';
import { message } from '../store/toastStore.js';
import { projectOptionLabel } from '../utils/projectOptionLabel.js';
import { withAppTimeZone } from '../utils/appTime.js';
import {
  describeFrequency, emptyScheduleForm, filterSchedules, issueHref, scheduleCreateRequest, scheduleFormFromView,
  scheduleUpdatePayload, SCHEDULE_KINDS, todoScheduleForm
} from './automationsModel.js';
import './Automations.css';

const ScheduleEditor = lazy(() => import('./schedules/ScheduleEditor.jsx'));
const REFRESH_INTERVAL_MS = 30_000;
const KIND_ICONS = { issue_once: CalendarClock, legacy: AlertTriangle, recurring_issue: Repeat, reminder: Bell };

export default function Automations() {
  const { t } = useI18n();
  const projects = useDataStore(selectProjects);
  const refreshData = useDataStore(selectRefreshData);
  const [filters, setFilters] = useState({ includeArchived: false, kind: '', projectId: '', query: '' });
  const [state, setState] = useState({ error: '', items: [], loading: true });
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState(null);
  const [editor, setEditor] = useState(() => {
    const draft = peekNavigationIntent(AUTOMATION_DRAFT_INTENT);
    return draft ? { form: todoScheduleForm(draft), fromTodo: true, lockKind: true, mode: 'create' } : null;
  });
  useEffect(() => { clearNavigationIntent(AUTOMATION_DRAFT_INTENT); }, []);
  const [submitting, setSubmitting] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { includeArchived, projectId } = filters;

  const loadList = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState(previous => ({ ...previous, loading: true }));
    try {
      const result = await schedulesApi.list({ includeArchived, projectId });
      const items = result.schedules || [];
      setState({ error: '', items, loading: false });
      setSelectedId(current => current && items.some(item => item.id === current) ? current : items[0]?.id || '');
    } catch (error) {
      setState(previous => ({ ...previous, error: error.message || t('schedules.loadFailed'), loading: false }));
    }
  }, [includeArchived, projectId, t]);

  const loadDetail = useCallback(async id => {
    if (!id) { setDetail(null); return; }
    try { setDetail((await schedulesApi.detail(id)).schedule || null); } catch { setDetail(null); }
  }, []);

  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { setConfirmCancel(false); loadDetail(selectedId); }, [loadDetail, selectedId]);
  useEffect(() => {
    const refresh = () => { loadList({ silent: true }); if (selectedId) loadDetail(selectedId); };
    const interval = window.setInterval(refresh, REFRESH_INTERVAL_MS);
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (String(event?.type || '').startsWith('automation.')) refresh();
    });
    return () => { window.clearInterval(interval); unsubscribe(); };
  }, [loadDetail, loadList, selectedId]);

  const visibleItems = useMemo(() => filterSchedules(state.items, filters), [filters, state.items]);
  const counts = useMemo(() => Object.fromEntries(SCHEDULE_KINDS.map(kind => [kind, state.items.filter(item => item.kind === kind).length])), [state.items]);
  const current = detail && detail.id === selectedId ? detail : state.items.find(item => item.id === selectedId) || null;
  const closeEditor = useCallback(() => setEditor(null), []);
  const afterChange = async id => {
    await loadList({ silent: true });
    if (id) { setSelectedId(id); await loadDetail(id); }
    refreshData?.(['automations']);
  };

  const save = async () => {
    if (!editor || submitting) return;
    setSubmitting('save');
    try {
      let saved;
      if (editor.mode === 'create') {
        const { kind, payload } = scheduleCreateRequest(editor.form);
        const result = kind === 'issue_once' ? await schedulesApi.scheduleIssue(payload) : await schedulesApi.createRecurring(payload);
        saved = result.schedule;
        message.success(t(result.replaced_schedule_ids?.length ? 'schedules.replaced' : 'schedules.created'));
      } else {
        saved = (await schedulesApi.update(editor.id, scheduleUpdatePayload(editor.form))).schedule;
        message.success(t('schedules.updated'));
      }
      setEditor(null);
      await afterChange(saved?.id);
    } catch (error) {
      message.error(error.message || t('schedules.saveFailed'));
    } finally { setSubmitting(''); }
  };

  const control = async action => {
    if (!current || submitting) return;
    setSubmitting(action);
    try {
      if (action === 'run') {
        await schedulesApi.runNow(current.id);
        message.success(t('schedules.runQueued'));
      } else if (action === 'cancel') {
        await schedulesApi.setStatus(current.id, 'archived');
        setConfirmCancel(false);
        message.success(t('schedules.cancelled'));
      } else {
        const status = current.status === 'active' ? 'paused' : 'active';
        await schedulesApi.setStatus(current.id, status);
        message.success(status === 'paused' ? t('schedules.paused') : t('schedules.activated'));
      }
      await afterChange(current.id);
    } catch (error) {
      message.error(error.message || t('schedules.actionFailed'));
    } finally { setSubmitting(''); }
  };

  return <div className="automations-page bg-grid-tech animate-fade-in">
    <header className="automations-hero">
      <div>
        <h1>{t('nav.automations')}</h1>
        <p>{t('schedules.description')}</p>
      </div>
      <div className="automations-hero-actions">
        <button className="btn btn-secondary" disabled={state.loading} onClick={() => loadList()} type="button"><RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />{t('schedules.refresh')}</button>
        <button className="btn btn-primary" onClick={() => setEditor({ form: emptyScheduleForm('issue_once', filters.projectId || projects[0]?.id || ''), mode: 'create' })} type="button"><Plus size={14} />{t('schedules.create')}</button>
      </div>
    </header>

    <ScheduleFilters counts={counts} filters={filters} projects={projects} setFilters={setFilters} total={state.items.length} />
    <div className="automations-workspace">
      <ScheduleList error={state.error} items={visibleItems} loading={state.loading} onRetry={() => loadList()} onSelect={setSelectedId} selectedId={selectedId} />
      <ScheduleDetail
        confirmCancel={confirmCancel}
        onConfirmCancel={setConfirmCancel}
        onControl={control}
        onEdit={() => current && setEditor({ form: scheduleFormFromView(current), id: current.id, mode: 'edit', title: current.name })}
        schedule={current}
        submitting={submitting}
      />
    </div>
    {editor ? <Suspense fallback={null}><ScheduleEditor editor={editor} onCancel={closeEditor} onChange={form => setEditor(previous => ({ ...previous, form }))} onSave={save} projects={projects} submitting={submitting === 'save'} /></Suspense> : null}
  </div>;
}

function ScheduleFilters({ counts, filters, projects, setFilters, total }) {
  const nodesById = useProjectNodes();
  const { t } = useI18n();
  const update = (key, value) => setFilters(current => ({ ...current, [key]: value }));
  return <section aria-label={t('schedules.filters')} className="schedule-filters">
    <div aria-label={t('schedules.kindTabs')} className="schedule-kind-tabs" role="tablist">
      {['', ...SCHEDULE_KINDS].filter(kind => kind !== 'legacy' || counts.legacy).map(kind => <button aria-selected={filters.kind === kind} key={kind || 'all'} onClick={() => update('kind', kind)} role="tab" type="button">
        {t(`schedules.kind.${kind || 'all'}`)}<span>{kind ? counts[kind] : total}</span>
      </button>)}
    </div>
    <div className="automations-filters">
      <label className="automation-search"><Search size={14} /><input aria-label={t('schedules.search')} onChange={event => update('query', event.target.value)} placeholder={t('schedules.searchPlaceholder')} value={filters.query} /></label>
      <label><FolderGit2 size={14} /><select aria-label={t('schedules.projectFilter')} onChange={event => update('projectId', event.target.value)} value={filters.projectId}><option value="">{t('schedules.allProjects')}</option>{projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}</select></label>
      <label className="schedule-archived-toggle"><input checked={filters.includeArchived} onChange={event => update('includeArchived', event.target.checked)} type="checkbox" /><span>{t('schedules.showArchived')}</span></label>
    </div>
  </section>;
}

function ScheduleList({ error, items, loading, onRetry, onSelect, selectedId }) {
  const { language, t } = useI18n();
  return <aside className="automation-list-panel">
    <div className="automation-panel-title"><span>{t('schedules.list')}</span><strong>{items.length}</strong></div>
    {error ? <ScheduleState error={error} onRetry={onRetry} /> : loading && items.length === 0 ? <ScheduleState loading /> : items.length === 0 ? <ScheduleState /> : (
      <div className="automation-list">{items.map(item => {
        const Icon = KIND_ICONS[item.kind] || CalendarClock;
        return <button className={`automation-row ${selectedId === item.id ? 'active' : ''}`} key={item.id} onClick={() => onSelect(item.id)} type="button">
          <span className={`automation-status-dot ${item.status}`} />
          <span>
            <strong>{item.name}</strong>
            <small><Icon size={13} />{t(`schedules.kind.${item.kind}`)} · {item.kind === 'recurring_issue' ? describeFrequency(item, t) : formatTime(item.next_run_at, language) || t(`schedules.status.${item.status}`)}</small>
            <em>{item.project_id || '—'}{item.issue_id ? ` · #${item.issue_id}` : ''}</em>
          </span>
          <ChevronRight size={14} />
        </button>;
      })}</div>
    )}
  </aside>;
}

function ScheduleDetail({ confirmCancel, onConfirmCancel, onControl, onEdit, schedule, submitting }) {
  const { language, t } = useI18n();
  if (!schedule) return <main className="automation-detail-panel"><ScheduleState detail /></main>;
  const archived = schedule.status === 'archived';
  const editable = !archived && (schedule.kind === 'issue_once' || schedule.kind === 'recurring_issue');
  const run = schedule.latest_run;
  return <main className="automation-detail-panel">
    <header className="automation-detail-header">
      <div>
        <div className="automation-detail-id ds-mono-label">{t(`schedules.kind.${schedule.kind}`)}</div>
        <h2>{schedule.name}</h2>
        <p className="schedule-kind-hint">{t(`schedules.kindHint.${schedule.kind}`)}</p>
      </div>
      {!archived ? <div className="automation-detail-actions">
        {editable ? <button className="btn btn-secondary" onClick={onEdit} type="button"><Pencil size={14} />{t('schedules.edit')}</button> : null}
        {schedule.kind !== 'legacy' ? <button className="btn btn-secondary" disabled={Boolean(submitting)} onClick={() => onControl('status')} type="button">{schedule.status === 'active' ? <CirclePause size={14} /> : <Play size={14} />}{schedule.status === 'active' ? t('schedules.pause') : t('schedules.resume')}</button> : null}
        {schedule.kind !== 'legacy' ? <button className="btn btn-secondary" disabled={schedule.status !== 'active' || Boolean(submitting)} onClick={() => onControl('run')} type="button"><Play size={14} />{submitting === 'run' ? t('schedules.queueing') : t('schedules.runNow')}</button> : null}
        <button className="btn btn-secondary btn-danger" disabled={Boolean(submitting)} onClick={() => onConfirmCancel(true)} type="button"><Trash2 size={14} />{t('schedules.cancelSchedule')}</button>
      </div> : null}
    </header>
    {confirmCancel ? <div className="schedule-confirm" role="alert">
      <span>{t('schedules.confirmCancel')}</span>
      <button className="btn btn-secondary" onClick={() => onConfirmCancel(false)} type="button">{t('schedules.keep')}</button>
      <button className="btn btn-secondary btn-danger" disabled={Boolean(submitting)} onClick={() => onControl('cancel')} type="button">{t('schedules.confirm')}</button>
    </div> : null}
    <div className="automation-facts">
      <Fact icon={CheckCircle2} label={t('schedules.fact.status')} value={t(`schedules.status.${schedule.status}`)} />
      <Fact icon={Clock3} label={t('schedules.fact.nextRun')} value={schedule.next_run_at && !archived ? formatTime(schedule.next_run_at, language) : t('schedules.noNextRun')} />
      {schedule.kind === 'recurring_issue' ? <Fact icon={Repeat} label={t('schedules.fact.frequency')} value={`${describeFrequency(schedule, t)} · ${schedule.timezone}`} /> : null}
      {schedule.issue_id ? <Fact icon={ListChecks} label={t('schedules.fact.issue')} value={<IssueLink issue={schedule.issue} id={schedule.issue_id} t={t} />} /> : null}
      <Fact icon={FolderGit2} label={t('schedules.fact.project')} value={schedule.project_id || '—'} />
      <Fact icon={FileClock} label={t('schedules.fact.lastRun')} value={run ? runSummary(run, t, language) : '—'} />
    </div>
    {schedule.goal ? <section className="schedule-goal"><span className="ds-mono-label">{t('schedules.goal')}</span><p>{schedule.goal}</p></section> : null}
    {schedule.reminder ? <section className="schedule-goal"><span className="ds-mono-label">{t('schedules.kind.reminder')}</span><p>{[schedule.reminder.title, schedule.reminder.summary].filter(Boolean).join('\n')}</p></section> : null}
    {schedule.recent_issues?.length ? <section className="schedule-goal"><span className="ds-mono-label">{t('schedules.recentIssues')}</span>
      <ul className="schedule-issue-links">{schedule.recent_issues.map(issue => <li key={issue.id}><IssueLink id={issue.id} issue={issue} t={t} /><small>{issue.status}</small></li>)}</ul>
    </section> : null}
    <History runs={schedule.runs || (run ? [run] : [])} />
  </main>;
}

function IssueLink({ id, issue, t }) {
  if (issue?.status === 'deleted') return <span>#{id} · {t('schedules.issueMissing')}</span>;
  return <a href={issueHref(id)}>#{id}{issue?.title ? ` ${issue.title}` : ''}</a>;
}

function Fact({ icon: Icon, label, value }) {
  return <div className="automation-fact"><Icon size={14} /><span><small className="ds-mono-label">{label}</small><strong>{value || '—'}</strong></span></div>;
}

function History({ runs }) {
  const { language, t } = useI18n();
  return <section className="automation-history">
    <div className="automation-history-title"><FileClock size={15} /><h3>{t('schedules.history')}</h3><span>{runs.length}</span></div>
    {runs.length === 0 ? <div className="automation-history-empty">{t('schedules.historyEmpty')}</div> : <div className="automation-timeline">{runs.map(run => (
      <article key={run.run_id}><span className={`history-mark ${run.status}`} /><div>
        <strong>{t(`schedules.run.${run.status}`)}</strong>
        <p>{runDetail(run, t, language)}</p>
        <small>{formatTime(run.scheduled_for, language)}{run.attempt_count > 1 ? ` · ${run.attempt_count}/${run.max_attempts}` : ''}</small>
      </div></article>
    ))}</div>}
  </section>;
}

function ScheduleState({ detail = false, error = '', loading = false, onRetry }) {
  const { t } = useI18n();
  if (error) return <div className="automation-state error"><AlertTriangle size={16} /><strong>{t('schedules.unavailable')}</strong><p>{error}</p><button className="btn btn-secondary" onClick={onRetry} type="button">{t('schedules.retry')}</button></div>;
  if (loading) return <div className="automation-state"><RefreshCw className="is-spinning" size={16} /><strong>{t('schedules.loading')}</strong></div>;
  return <div className="automation-state"><CalendarClock size={34} /><strong>{detail ? t('schedules.selectDetail') : t('schedules.empty')}</strong><p>{detail ? t('schedules.selectDetailDescription') : t('schedules.emptyDescription')}</p></div>;
}

function runSummary(run, t, language) {
  if (run.status === 'queued' && run.next_attempt_at && run.attempt_count > 0) {
    return t('schedules.retryAt', { attempt: run.attempt_count, max: run.max_attempts, time: formatTime(run.next_attempt_at, language) });
  }
  return `${t(`schedules.run.${run.status}`)} · ${formatTime(run.completed_at || run.scheduled_for, language)}`;
}

function runDetail(run, t, language) {
  const late = /^late catch-up for (.+)$/.exec(run.detail || '');
  if (late) return t('schedules.lateRun', { time: formatTime(late[1], language) });
  if (run.status === 'queued' && run.next_attempt_at && run.attempt_count > 0) return `${runSummary(run, t, language)} · ${run.detail}`;
  return run.detail || '—';
}

function formatTime(value, language) {
  return value ? new Date(value).toLocaleString(language, withAppTimeZone({ hour12: false })) : '';
}
