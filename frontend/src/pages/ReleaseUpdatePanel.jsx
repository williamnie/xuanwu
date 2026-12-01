import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { systemApi } from '../api/system.js';
import { message } from '../store/toastStore.js';
import { isActiveReleaseJob, releaseStatus } from './releaseUpdateModel.js';
import './ReleaseUpdatePanel.css';
import { tx } from '../i18n/tx.js';

const POLL_INTERVAL_MS = 2_000;

export default function ReleaseUpdatePanel() {
  const state = useReleaseUpdate();
  if (!state.data && state.loading) return <ReleaseUpdateLoading />;
  const data = state.data || {};
  const job = data.job || null;
  const active = isActiveReleaseJob(job);
  return (
    <section className="settings-release-update" aria-label={tx('s.ReleaseUpdatePanel.1')}>
      <ReleaseUpdateHeader loading={state.loading} onRefresh={() => state.load(true)} />
      {state.error || data.check_error ? <div className="settings-release-update__error" role="alert">{state.error || data.check_error}</div> : null}
      <div className="settings-release-update__facts">
        <ReleaseFact label="CURRENT" value={data.current || job?.from_version || 'unknown'} />
        <ReleaseFact label="LATEST" value={data.latest || job?.target_version || 'unknown'} />
        <ReleaseFact label="STATUS" value={releaseStatus(data, job)} tone={releaseTone(data, job)} />
      </div>
      <ReleaseUpdateBody active={active} data={data} job={job} state={state} />
    </section>
  );
}

function useReleaseUpdate() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const load = useCallback(async (refresh = false, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setData(await systemApi.getReleaseUpdate({ refresh }));
      setError('');
    } catch (loadError) {
      if (!quiet) setError(loadError.message || tx('s.ReleaseUpdatePanel.2'));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const activeJob = isActiveReleaseJob(data?.job);
  useEffect(() => {
    if (!activeJob) return undefined;
    const timer = setInterval(() => { void load(false, true); }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [activeJob, load]);
  const start = useCallback(async () => {
    const version = data?.latest;
    if (!version || submitting) return;
    setSubmitting(true);
    try {
      const accepted = await systemApi.startReleaseUpdate(version);
      setData((current) => ({ ...current, job: accepted.job }));
      setConfirming(false);
      setError('');
      message.success(tx('s.ReleaseUpdatePanel.3'));
    } catch (startError) {
      setError(startError.message || tx('s.ReleaseUpdatePanel.4'));
    } finally {
      setSubmitting(false);
    }
  }, [data?.latest, submitting]);
  return { confirming, data, error, load, loading, setConfirming, start, submitting };
}

function ReleaseUpdateHeader({ loading, onRefresh }) {
  return (
    <header className="settings-release-update__header">
      <div>
        <div className="settings-release-update__eyebrow">RELEASE UPDATE</div>
        <h2><Download aria-hidden="true" size={16} />{tx('s.ReleaseUpdatePanel.5')}</h2>
        <p>{tx('s.ReleaseUpdatePanel.6')}</p>
      </div>
      <button className="btn btn-secondary" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw aria-hidden="true" className={loading ? 'spin-animation' : ''} size={14} />{tx('s.ReleaseUpdatePanel.7')}</button>
    </header>
  );
}

function ReleaseUpdateBody({ active, data, job, state }) {
  const status = releaseStatus(data, job);
  if (!data.supported) {
    return <p className="settings-release-update__note">{tx('s.ReleaseUpdatePanel.8')}</p>;
  }
  if (active) {
    return (
      <div className="settings-release-update__running" aria-live="polite">
        <Loader2 aria-hidden="true" className="spin-animation" size={15} />
        <div><strong>{job.state === 'pending' ? tx('s.ReleaseUpdatePanel.9') : tx('s.ReleaseUpdatePanel.10')}</strong><span>{tx('s.ReleaseUpdatePanel.11')}</span></div>
      </div>
    );
  }
  if (status === 'failed') {
    return (
      <div className="settings-release-update__result is-error">
        <AlertTriangle aria-hidden="true" size={15} />
        <div><strong>{tx('s.ReleaseUpdatePanel.12')}</strong><span>{tx('s.ReleaseUpdatePanel.13')}{job.error_code || 'unknown'}{tx('s.ReleaseUpdatePanel.14')}</span></div>
      </div>
    );
  }
  if (status === 'succeeded') {
    return (
      <div className="settings-release-update__result is-success">
        <CheckCircle2 aria-hidden="true" size={15} />
        <div><strong>{tx('s.ReleaseUpdatePanel.15')}</strong><span>{tx('s.ReleaseUpdatePanel.16')} {job.target_version}{tx('s.ReleaseUpdatePanel.17')}</span></div>
      </div>
    );
  }
  if (!data.update_available) {
    return <div className="settings-release-update__current"><CheckCircle2 aria-hidden="true" size={15} /><span>{tx('s.ReleaseUpdatePanel.18')}</span></div>;
  }
  if (state.confirming) {
    return (
      <div className="settings-release-update__confirm" role="alert">
        <ShieldCheck aria-hidden="true" size={16} />
        <div><strong>{tx('s.ReleaseUpdatePanel.19')} {data.latest}{tx('s.ReleaseUpdatePanel.20')}</strong><span>{tx('s.ReleaseUpdatePanel.21')}</span></div>
        <div className="settings-release-update__actions">
          <button className="btn btn-primary" disabled={state.submitting} onClick={state.start} type="button">
            {state.submitting ? <Loader2 aria-hidden="true" className="spin-animation" size={13} /> : <Download aria-hidden="true" size={13} />}{tx('s.ReleaseUpdatePanel.22')}</button>
          <button className="btn btn-secondary" disabled={state.submitting} onClick={() => state.setConfirming(false)} type="button">{tx('s.ReleaseUpdatePanel.23')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="settings-release-update__available">
      <div><strong>{tx('s.ReleaseUpdatePanel.24')} {data.latest}</strong><span>{tx('s.ReleaseUpdatePanel.25')}</span></div>
      <button className="btn btn-primary" onClick={() => state.setConfirming(true)} type="button"><Download aria-hidden="true" size={13} />{tx('s.ReleaseUpdatePanel.26')}</button>
    </div>
  );
}

function ReleaseFact({ label, tone = '', value }) {
  return <div className={`settings-release-update__fact${tone ? ` ${tone}` : ''}`}><span>{label}</span><strong>{value}</strong></div>;
}

function ReleaseUpdateLoading() {
  return <section className="settings-release-update settings-release-update__loading"><Loader2 aria-hidden="true" className="spin-animation" size={15} />{tx('s.ReleaseUpdatePanel.27')}</section>;
}

function releaseTone(data, job) {
  const status = releaseStatus(data, job);
  if (status === 'failed') return 'is-error';
  if (status === 'succeeded' || status === 'current') return 'is-success';
  if (status === 'available' || status === 'pending' || status === 'running') return 'is-warning';
  return '';
}
