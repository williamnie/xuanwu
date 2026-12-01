import { useEffect, useState } from 'react';
import { Terminal } from 'lucide-react';
import { runsApi } from '../../api/runs.js';
import { TurnItem } from '../sessions/SessionTranscriptTurns.jsx';
import { EmptyState, ErrorState } from './RunDetailPrimitives.jsx';
import { tx } from '../../i18n/tx.js';

/** Completed attempts can be read even when their native session is unavailable. */
export default function RunCompletedTranscript({ run, attempt, children }) {
  const [page, setPage] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    runsApi.getRunTranscript(run.id, { attemptId: attempt?.id || '', limit: 200 })
      .then(result => { if (active) { setPage(result); setError(''); } })
      .catch(reason => { if (active) setError(reason.message || tx('s.runs.RunCompletedTranscript.1')); });
    return () => { active = false; };
  }, [run.id, attempt?.id, revision]);
  // React Compiler 负责记忆化；手写 useCallback 的依赖与 page.nextCursor 不一致会让 lint 失败。
  const loadMore = async () => {
    setLoading(true);
    try {
      const older = await runsApi.getRunTranscript(run.id, { attemptId: attempt?.id || '', beforeId: page.nextCursor, limit: 200 });
      setPage(current => ({ ...older, data: [...older.data, ...current.data] }));
      setError('');
    } catch (reason) { setError(reason.message || tx('s.runs.RunCompletedTranscript.1')); }
    finally { setLoading(false); }
  };
  if (!page) return error ? <ErrorState error={error} onRetry={() => setRevision(value => value + 1)} />
    : <EmptyState icon={Terminal} text={tx('s.runs.RunCompletedTranscript.2')} />;
  if (!page.summary_mode) return children;
  return <section className="run-provider-drilldown client-chat-area">
    <header><div><Terminal size={15} /><strong>{tx('s.runs.RunCompletedTranscript.3')}</strong></div><span>{tx('s.runs.RunCompletedTranscript.4')}</span></header>
    <div className="session-transcript">
      {page.nextCursor ? <button type="button" disabled={loading} onClick={loadMore}>{loading ? tx('s.runs.RunCompletedTranscript.5') : tx('s.runs.RunCompletedTranscript.6')}</button> : null}
      {error ? <ErrorState error={error} onRetry={loadMore} /> : null}
      <CompletedTurnList runId={run.id} data={page.data} provider="codex" />
    </div>
  </section>;
}

export function CompletedTurnList({ data, provider, runId }) {
  return <div className="session-transcript-content">{data.map((message, index) =>
    <TurnItem key={message.id} turn={{ id: message.id, runId, items: [message], completedAt: message.created_at }} turnIndex={index} provider={provider} />,
  )}</div>;
}
