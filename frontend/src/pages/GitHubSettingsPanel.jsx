import { projectOptionLabel } from '../utils/projectOptionLabel.js';
import { useProjectNodes } from '../store/useProjectNodes.js';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { githubSettingsApi } from '../api/githubSettings.js';
import { APPLY_PENDING_COPY, canRetryApply, classifyApplyError, resolveUncertainApply } from './githubSaveApply.js';
import { GITHUB_OPERATIONS, githubApplicationLabel, githubConnectionLabel, githubDraftDirty, githubIntakeLabel, githubPhaseLabel, githubSettingsReducer, initialGitHubSettings, newGitHubRepository } from './githubSettingsModel.js';
import './GitHubSettingsPanel.css';
import { tx } from '../i18n/tx.js';

export default function GitHubSettingsPanel() {
  const [state, dispatch] = useReducer(githubSettingsReducer, undefined, initialGitHubSettings);
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const load = useCallback(async (signal) => {
    const current = ++sequence.current;
    dispatch({ type: 'start', operation: 'load' });
    try {
      const remote = await githubSettingsApi.get(signal ? { signal } : {});
      if (!signal?.aborted && current === sequence.current) dispatch({ type: 'loaded', remote });
    } catch (error) {
      if (!signal?.aborted && current === sequence.current) dispatch({ type: 'error', message: error.message, status: error.status });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => { controller.abort(); sequence.current += 1; };
  }, [load]);
  async function action(operation) {
    if (state.busy || inFlight.current) return;
    inFlight.current = true;
    const current = ++sequence.current;
    dispatch({ type: 'start', operation });
    try {
      if (operation === 'test') {
        const result = await githubSettingsApi.test(state.draft);
        if (current === sequence.current) dispatch({ type: 'tested', result });
        return;
      }
      let savedRevision = state.savedRevision;
      if (operation === 'save-apply') {
        const saved = await githubSettingsApi.save(state.revision, state.draft);
        if (current !== sequence.current) return;
        dispatch({ type: 'saved', remote: saved, keepBusy: true });
        savedRevision = saved.revision;
      }
      await applySaved(savedRevision, current);
    } catch (error) {
      let remote;
      if (error.status === 409) {
        try { remote = await githubSettingsApi.get(); } catch { /* 读取失败时保留草稿，等待显式刷新后才能解决冲突。 */ }
      }
      if (current === sequence.current) dispatch({ type: 'error', message: error.message || tx('s.GitHubSettingsPanel.1'), status: error.status, remote });
    } finally { inFlight.current = false; }
  }
  // 只用“自己保存的那个 revision”调用应用；冲突时不拿新读到的 revision 自动重试。
  async function applySaved(savedRevision, current) {
    try {
      const applied = await githubSettingsApi.reload(savedRevision);
      if (current === sequence.current) dispatch({ type: 'applied', remote: applied });
    } catch (error) {
      const kind = classifyApplyError(error);
      if (kind === 'config_conflict' || kind === 'failed') throw error;
      let remote;
      try { remote = await githubSettingsApi.get(); } catch { /* 读不到最新状态时按未确认处理。 */ }
      if (current !== sequence.current) return;
      if (kind === 'unconfirmed') {
        const resolved = resolveUncertainApply(remote, savedRevision);
        if (resolved === 'applied') return dispatch({ type: 'applied', remote });
        if (resolved === 'config_conflict') return dispatch({ type: 'error', message: tx('s.GitHubSettingsPanel.2'), status: 409, remote });
      }
      dispatch({ type: 'apply-pending', reason: kind, remote });
    }
  }
  return <GitHubSettingsView state={state} dispatch={dispatch} onRefresh={() => load()} onAction={action} />;
}

const GITHUB_AUTH_LABELS = { connector: tx('s.GitHubSettingsPanel.3'), 'gh-cli': tx('s.GitHubSettingsPanel.4'), 'github-app': tx('s.GitHubSettingsPanel.5') };

export function GitHubSettingsView({ state, dispatch, onRefresh, onAction }) {
  const { remote, draft, busy } = state;
  const dirty = githubDraftDirty(state);
  const edit = patch => dispatch({ type: 'edit', draft: { ...draft, ...patch } });
  return (
    <section className="github-settings" aria-label={tx('s.GitHubSettingsPanel.6')}>
      <header className="github-settings__header">
        <div><small>GITHUB INTAKE</small><h2>{tx('s.GitHubSettingsPanel.6')}</h2></div>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" /> {tx('s.GitHubSettingsPanel.7')}</button>
      </header>
      <p>{tx('s.GitHubSettingsPanel.8')}</p>
      {state.error && <p className="github-settings__error" role="alert">{state.error}</p>}
      {!remote ? <p role="status">{busy ? tx('s.GitHubSettingsPanel.9') : tx('s.GitHubSettingsPanel.10')}</p> : <>
        <div className="github-settings__facts" aria-live="polite">
          <div><small>APPLICATION</small><strong>{githubApplicationLabel(remote.application.status)}</strong></div>
          <div><small>POLLING</small><strong>{remote.runtime.enabled ? remote.runtime.running ? tx('s.GitHubSettingsPanel.11') : tx('s.GitHubSettingsPanel.12') : tx('s.GitHubSettingsPanel.13')}</strong></div>
          <div><small>LAST POLL</small><strong>{remote.runtime.last_run_at || tx('s.GitHubSettingsPanel.14')}</strong></div>
        </div>
        {remote.runtime.last_error && <p className="github-settings__error">{tx('s.GitHubSettingsPanel.15')}{remote.runtime.last_error}</p>}
        <p>{remote.permissions.note}</p>
        <form onSubmit={event => { event.preventDefault(); onAction('save-apply'); }}>
          <fieldset className="github-settings__form" disabled={busy}>
            <legend className="sr-only">{tx('s.GitHubSettingsPanel.16')}</legend>
            <label className="github-settings__check"><input type="checkbox" checked={draft.enabled} onChange={event => edit({ enabled: event.target.checked })} />{tx('s.GitHubSettingsPanel.17')}</label>
            {draft.repositories.map((repository, index) => <RepositoryEditor key={index} repository={repository} index={index} projects={remote.projects}
              onChange={patch => edit({ repositories: draft.repositories.map((item, i) => i === index ? { ...item, ...patch } : item) })}
              onRemove={() => edit({ repositories: draft.repositories.filter((_, i) => i !== index) })} />)}
            <div><button className="btn btn-secondary" type="button" disabled={draft.repositories.length >= 32} onClick={() => edit({ repositories: [...draft.repositories, newGitHubRepository(remote.projects[0]?.id)] })}>{tx('s.GitHubSettingsPanel.18')}</button></div>
            <p className="github-settings__auth-line">{tx('s.GitHubSettingsPanel.19')}{GITHUB_AUTH_LABELS[draft.auth.mode] || draft.auth.mode}{remote.credential.reference ? ` · ${remote.credential.reference}` : ''}</p>
            <details className="github-settings__more">
              <summary>{tx('s.GitHubSettingsPanel.20')}</summary>
              <div className="github-settings__fields">
                <label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.21')}</span><select className="form-control" value={draft.auth.mode} onChange={event => edit({ auth: { ...draft.auth, mode: event.target.value } })}>{Object.entries(GITHUB_AUTH_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                <label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.22')}</span><input className="form-control" type="number" min="15" max="3600" step="1" required value={draft.pollIntervalSeconds} onChange={event => edit({ pollIntervalSeconds: Number(event.target.value) })} /></label>
              </div>
              <p>{tx('s.GitHubSettingsPanel.23')}</p>
              {draft.auth.mode === 'github-app' && <div className="github-settings__fields">{[['appId', 'App ID'], ['installationId', 'Installation ID'], ['privateKeyRef', tx('s.GitHubSettingsPanel.24')]].map(([key, title]) => <label key={key}><span className="ds-mono-label">{title}</span><input className="form-control" required value={draft.auth[key]} onChange={event => edit({ auth: { ...draft.auth, [key]: event.target.value } })} /></label>)}</div>}
            </details>
            <p>{tx('s.GitHubSettingsPanel.25')}</p>
            <div className="github-settings__actions">
              <span>{dirty ? tx('s.GitHubSettingsPanel.26') : state.applyPending ? tx('s.GitHubSettingsPanel.27') : remote.application.status === 'applied' ? tx('s.GitHubSettingsPanel.28') : githubApplicationLabel(remote.application.status)}</span>
              <button className="btn btn-secondary" type="button" disabled={!draft.repositories.length} aria-busy={busy && state.operation === 'test'} onClick={() => onAction('test')}>{tx('s.GitHubSettingsPanel.29')}</button>
              {canRetryApply(state, dirty) ? <button className="btn btn-secondary" type="button" onClick={() => onAction('apply')}>{tx('s.GitHubSettingsPanel.30')}</button> : null}
              <button className="btn btn-primary" type="submit" disabled={state.conflict || (!dirty && !state.applyPending && remote.application.status === 'applied')} aria-busy={busy && state.operation === 'save-apply'}>{tx('s.GitHubSettingsPanel.31')}</button>
            </div>
          </fieldset>
        </form>
        {state.applyPending ? <p className="github-settings__pending" role="status">{APPLY_PENDING_COPY[state.applyPending]}</p> : null}
        {state.conflict && <div className="github-settings__conflict" role="status"><p>{tx('s.GitHubSettingsPanel.32')}{state.conflictNeedsRefresh ? tx('s.GitHubSettingsPanel.33') : tx('s.GitHubSettingsPanel.34')}</p>
          <details><summary>{state.conflictNeedsRefresh ? tx('s.GitHubSettingsPanel.35') : tx('s.GitHubSettingsPanel.36')}</summary><pre>{JSON.stringify(remote.settings, null, 2)}</pre></details>
          <div className="github-settings__actions"><button className="btn btn-secondary" disabled={busy || state.conflictNeedsRefresh} onClick={() => dispatch({ type: 'use-server' })}>{tx('s.GitHubSettingsPanel.37')}</button><button className="btn btn-secondary" disabled={busy || state.conflictNeedsRefresh} onClick={() => dispatch({ type: 'rebase' })}>{tx('s.GitHubSettingsPanel.38')}</button></div>
        </div>}
        {state.notice && <p role="status">{state.notice}</p>}
        {state.testResult && <div className="github-settings__results" role="status">
          <h3>{tx('s.GitHubSettingsPanel.39')}</h3>{state.testResult.repositories.map(item => <p key={item.repository}><strong>{item.repository}</strong> · {githubConnectionLabel(item.status)}</p>)}
          <p>{tx('s.GitHubSettingsPanel.40')}</p>
        </div>}
        {remote.application.status === 'pending' && <details><summary>{tx('s.GitHubSettingsPanel.41')}</summary><pre>{JSON.stringify(remote.application.active_settings, null, 2)}</pre></details>}
        <details className="github-settings__more"><summary>{tx('s.GitHubSettingsPanel.42')}</summary><CaseStatus repositories={remote.repositories} /></details>
      </>}
    </section>
  );
}

function RepositoryEditor({ repository, index, projects, onChange, onRemove }) {
  const nodesById = useProjectNodes();
  return <fieldset className="github-settings__repository">
    <legend>{tx('s.GitHubSettingsPanel.43')} {index + 1}</legend>
    <div className="github-settings__fields">
      <label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.44')}</span><input className="form-control" required value={repository.repository} onChange={event => onChange({ repository: event.target.value })} /></label>
      <label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.45')}</span><select className="form-control" required value={repository.projectId} onChange={event => onChange({ projectId: event.target.value })}><option value="">{tx('s.GitHubSettingsPanel.46')}</option>{projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name)} · {project.id}</option>)}</select></label>
      <label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.47')}</span><input className="form-control" required maxLength={50} value={repository.intakeLabel} onChange={event => onChange({ intakeLabel: event.target.value })} /></label>
    </div>
    <div className="github-settings__operations">{GITHUB_OPERATIONS.map(([key, title, hint]) => <label className="github-settings__check" key={key}><input type="checkbox" checked={repository[key]} onChange={event => onChange({ [key]: event.target.checked })} /><span>{title}<small>{hint}</small></span></label>)}</div>
    <p>{tx('s.GitHubSettingsPanel.48')}</p>
    <details><summary>{tx('s.GitHubSettingsPanel.20')}</summary><div className="github-settings__fields"><label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.49')}</span><input className="form-control" value={repository.baseBranch} onChange={event => onChange({ baseBranch: event.target.value })} /></label><label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.50')}</span><select className="form-control" value={repository.ciFailureMode} onChange={event => onChange({ ciFailureMode: event.target.value })}><option value="repair">{tx('s.GitHubSettingsPanel.51')}</option><option value="report_only">{tx('s.GitHubSettingsPanel.52')}</option></select></label><label><span className="ds-mono-label">{tx('s.GitHubSettingsPanel.53')}</span><input className="form-control" maxLength={500} required={repository.ciFailureMode === 'report_only'} value={repository.ciFailureReason} onChange={event => onChange({ ciFailureReason: event.target.value })} /></label></div></details>
    <div><button className="btn btn-secondary" type="button" onClick={onRemove}>{tx('s.GitHubSettingsPanel.54')}</button></div>
  </fieldset>;
}
function CaseStatus({ repositories }) {
  return <div className="github-settings__cases"><h3>{tx('s.GitHubSettingsPanel.55')}</h3><p>{tx('s.GitHubSettingsPanel.56')}</p>
    {!repositories.length && <p>{tx('s.GitHubSettingsPanel.57')}</p>}
    {repositories.map(repository => <section key={repository.repository}><h4>{repository.repository}</h4><p>{tx('s.GitHubSettingsPanel.58')} {repository.project_id} {tx('s.GitHubSettingsPanel.59')} {repository.intake_label}</p>
      {!repository.cases.length ? <p>{tx('s.GitHubSettingsPanel.60')}</p> : <ol>{repository.cases.map(item => <li key={item.issue_number}>
        <div className="github-settings__case-heading"><strong>#{item.issue_number} · {githubPhaseLabel(item.phase)}</strong><span>CASE {item.stage}</span></div>
        <p>{githubIntakeLabel(item.intake_status)} · GitHub {item.external_state} {tx('s.GitHubSettingsPanel.61')} {item.source_revision}</p>
        <p>{item.issue_id ? `Work #${item.issue_id} · ${item.work_status}` : tx('s.GitHubSettingsPanel.62')}{item.pull_request_number ? ` · PR #${item.pull_request_number}` : tx('s.GitHubSettingsPanel.63')}</p>
        {item.last_error && <p className="github-settings__error">{item.last_error}</p>}
      </li>)}</ol>}{repository.truncated && <p>{tx('s.GitHubSettingsPanel.64')} {repository.total} {tx('s.GitHubSettingsPanel.65')}</p>}
    </section>)}
  </div>;
}
