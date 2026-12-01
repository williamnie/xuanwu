import { useI18n } from '../../i18n/context.js';
import './WorkFeedback.css';
import { tx } from '../../i18n/tx.js';

export default function WorkFeedback({ feedback }) {
  const { language } = useI18n();
  const english = language === 'en-US';
  if (!feedback) return null;
  const labels = english
    ? { received: 'Received · awaiting Xuanwu assistant processing', executing: 'In progress', completed: 'Completed · does not imply deployed', needs_input: 'More input needed', failed: 'Processing failed · awaiting Xuanwu assistant', cancelled: 'Cancelled' }
    : { received: tx('s.work.WorkFeedback.1'), executing: tx('s.work.WorkFeedback.2'), completed: tx('s.work.WorkFeedback.3'), needs_input: tx('s.work.WorkFeedback.4'), failed: tx('s.work.WorkFeedback.5'), cancelled: tx('s.work.WorkFeedback.6') };
  return <section className="work-feedback" aria-label={tx('s.work.WorkFeedback.7')}>
    <header><span>FEEDBACK</span><strong role="status" data-status={feedback.status}>{labels[feedback.status] || (tx('s.work.WorkFeedback.8'))}</strong></header>
    <p><strong>{tx('s.work.WorkFeedback.9')}{tx('s.work.WorkFeedback.10')}</strong>{feedback.question}</p>
    <p><strong>{tx('s.work.WorkFeedback.11')}{tx('s.work.WorkFeedback.10')}</strong>{feedback.feedback || feedback.action}</p>
    {feedback.next_question ? <p><strong>{tx('s.work.WorkFeedback.12')}{tx('s.work.WorkFeedback.10')}</strong>{feedback.next_question}</p> : null}
    {feedback.error ? <p role="alert">{feedback.error}</p> : null}
    <dl>
      <div><dt>REQUEST / VERSION</dt><dd>{feedback.review_request_id} · v{feedback.review_revision}</dd></div>
      <div><dt>RECEIVED</dt><dd>{feedback.received_at}</dd></div>
      <div><dt>RUN</dt><dd>{feedback.run ? `#${feedback.run.attempt} · ${feedback.run.id} · ${feedback.run.status}` : (tx('s.work.WorkFeedback.13'))}</dd></div>
      {feedback.run?.provider_session_id ? <div><dt>SESSION / TURN</dt><dd>{feedback.run.provider_session_id} / {feedback.run.provider_turn_id || '—'}</dd></div> : null}
      {feedback.origin_run_id ? <div><dt>ORIGIN RUN</dt><dd>{feedback.origin_run_id}</dd></div> : null}
    </dl>
    <p>{tx('s.work.WorkFeedback.14')}</p>
  </section>;
}
