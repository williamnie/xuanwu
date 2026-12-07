import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { eventsApi } from '../../api/events.js';
import { runsApi } from '../../api/runs.js';
import RunContextBar from '../runs/RunContextBar.jsx';
import RunDetail from '../runs/RunDetail.jsx';
import { RUN_REFRESH_EVENT_TYPES } from '../runs/runPageModel.js';
import '../runs/Runs.css';
import './WorkRunPanel.css';
import { tx } from '../../i18n/tx.js';

// 任务详情「执行」Tab 里选中那次执行的完整过程：实时会话、摘要、日志与尝试切换（2026-12-07）。
// 执行记录不再单独成页，这里是看一次执行全过程的唯一地方（取代 plan Q10 的「只在执行记录页看」）。
// 任务级已有重试，这里关掉执行级重试，避免同屏两个含义不同的重试。
export default function WorkRunPanel({ navigateTo, runId }) {
  const [run, setRun] = useState(null);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setError('');
    runsApi.getRun(runId, { signal: controller.signal })
      .then(response => {
        if (!active) return;
        setRun(response?.run || null);
        if (!response?.run) setError(tx('s.work.WorkRunPanel.1'));
      })
      .catch(loadError => {
        if (active && loadError?.name !== 'AbortError') setError(loadError.message || tx('s.work.WorkRunPanel.1'));
      });
    return () => { active = false; controller.abort(); };
  }, [runId, reloadToken]);

  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (!RUN_REFRESH_EVENT_TYPES.has(event?.type) || timer) return;
      timer = window.setTimeout(() => { timer = 0; setReloadToken(value => value + 1); }, 250);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, []);

  if (!run || run.id !== runId) {
    return (
      <div className="work-run-panel is-placeholder" role={error ? 'alert' : 'status'}>
        {error ? <span>{error}</span> : <><LoaderCircle className="is-spinning" size={14} /><span>{tx('s.work.WorkRunPanel.2')}</span></>}
        {error ? <button className="work-action-secondary" onClick={() => setReloadToken(value => value + 1)} type="button">{tx('s.work.WorkRunPanel.3')}</button> : null}
      </div>
    );
  }

  return (
    <div aria-label={tx('s.work.WorkRunPanel.4', { value: run.sequence || '?' })} className="work-run-panel" role="region">
      <RunContextBar allowRetry={false} navigateTo={navigateTo} onRunChanged={setRun} run={run} showWorkLink={false} />
      <RunDetail navigateTo={navigateTo} run={run} />
    </div>
  );
}
