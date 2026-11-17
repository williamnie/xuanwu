import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { schedulesApi } from '../../api/schedules.js';
import { useI18n } from '../../i18n/context.js';
import { message } from '../../store/toastStore.js';
import { withAppTimeZone } from '../../utils/appTime.js';
import { issueScheduleForm, scheduleFormFromView, scheduleUpdatePayload } from '../automationsModel.js';

const ScheduleEditor = lazy(() => import('../schedules/ScheduleEditor.jsx'));

/**
 * Issue 详情工具栏里的「定时执行」：没有定时时新建，已有待执行的定时则显示时间并可改时间。
 * 同一 Issue 只保留一个待执行定时（后端替换），所以这里只看最近一个。
 */
export default function IssueScheduleControl({ canSchedule, issueId: rawIssueId, projectId }) {
  const issueId = Number(rawIssueId) || 0;
  const { language, t } = useI18n();
  const [pending, setPending] = useState(null);
  const [editor, setEditor] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!issueId) return;
    try {
      const result = await schedulesApi.list({ issueId, kind: 'issue_once' });
      setPending((result.schedules || []).find(item => item.issue_id === issueId && item.status === 'active') || null);
    } catch { setPending(null); }
  }, [issueId]);
  useEffect(() => { load(); }, [load]);

  if (!issueId || (!canSchedule && !pending)) return null;
  const open = () => setEditor(pending
    ? { form: scheduleFormFromView(pending), id: pending.id, lockKind: true, mode: 'edit', title: t('schedules.issueDialogTitle') }
    : { form: issueScheduleForm(issueId, projectId), lockIssue: true, lockKind: true, mode: 'create', title: t('schedules.issueDialogTitle') });
  const save = async () => {
    if (!editor || submitting) return;
    setSubmitting(true);
    try {
      if (editor.mode === 'edit') await schedulesApi.update(editor.id, scheduleUpdatePayload(editor.form));
      else await schedulesApi.scheduleIssue({ issue_id: issueId, run_at: editor.form.run_at, timezone: editor.form.timezone });
      message.success(t(editor.mode === 'edit' ? 'schedules.updated' : 'schedules.created'));
      setEditor(null);
      await load();
    } catch (error) {
      message.error(error.message || t('schedules.saveFailed'));
    } finally { setSubmitting(false); }
  };
  const label = pending?.next_run_at
    ? t('schedules.issueScheduled', { time: new Date(pending.next_run_at).toLocaleString(language, withAppTimeZone({ hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) })
    : t('schedules.issueButton');
  return <>
    <button onClick={open} type="button"><CalendarClock size={14} /> {label}</button>
    {editor ? <Suspense fallback={null}><ScheduleEditor editor={editor} onCancel={() => setEditor(null)} onChange={form => setEditor(previous => ({ ...previous, form }))} onSave={save} submitting={submitting} /></Suspense> : null}
  </>;
}
