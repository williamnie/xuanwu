import { useCallback, useEffect, useReducer, useRef } from 'react';
import { LoaderCircle, RefreshCw, TestTube2 } from 'lucide-react';
import { jevSkillApi } from '../api/jevSkill.js';
import {
  initialJevState, JEV_SCOPES, jevAvailabilityLabel, jevDraftError,
  jevPayload, jevSettingsReducer,
} from './jevSkillSettingsModel.js';
import './JevSkillSettings.css';
import { withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

export default function JevSkillSettings({ onStatus }) {
  const state = useJevSettings(onStatus);
  return (
    <section className="jev-settings" aria-label={tx('s.JevSkillSettings.1')}>
      <div className="jev-settings__heading">
        <h4>{tx('s.JevSkillSettings.2')}</h4>
        <button className="btn btn-secondary" disabled={state.busy} onClick={() => state.reload()} type="button">
          <RefreshCw aria-hidden="true" size={14} className={state.loading ? 'spin-animation' : ''} /> {tx('s.JevSkillSettings.3')}</button>
      </div>
      <p className="jev-settings__hint">{tx('s.JevSkillSettings.4')}</p>
      {state.error && <p className="jev-settings__error" role="alert">{state.error}</p>}
      {!state.remote ? (
        <p className="jev-settings__hint" role="status">{state.loading ? tx('s.JevSkillSettings.5') : tx('s.JevSkillSettings.6')}</p>
      ) : (
        <>
          <Availability remote={state.remote} />
          <JevForm state={state} />
          <RecentCalls calls={state.remote.recent_calls || []} />
        </>
      )}
    </section>
  );
}

function useJevSettings(onStatus) {
  const [state, dispatch] = useReducer(jevSettingsReducer, undefined, initialJevState);
  const readSequence = useRef(0);
  const reload = useCallback(async (signal) => {
    const sequence = ++readSequence.current;
    dispatch({ type: 'load-start' });
    try {
      const settings = await jevSkillApi.get(signal ? { signal } : {});
      if (signal?.aborted || sequence !== readSequence.current) return;
      dispatch({ type: 'loaded', settings });
      onStatus?.(settings);
    } catch (error) {
      if (signal?.aborted || sequence !== readSequence.current) return;
      dispatch({ type: 'load-error', error: error.message || tx('s.JevSkillSettings.7') });
    }
  }, [onStatus]);
  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal);
    return () => { controller.abort(); readSequence.current += 1; };
  }, [reload]);

  async function save(event) {
    event.preventDefault();
    if (state.loading || state.saving || state.testing) return;
    const error = jevDraftError(state.draft);
    if (error) { dispatch({ type: 'save-error', error }); return; }
    dispatch({ type: 'save-start' });
    try {
      const settings = await jevSkillApi.save(jevPayload(state.draft));
      dispatch({ type: 'saved', settings, revisions: state.revisions });
      onStatus?.(settings);
    } catch (failure) {
      dispatch({ type: 'save-error', error: safeError(failure, state.draft.api_key, tx('s.JevSkillSettings.8')) });
    }
  }

  async function testConnection() {
    if (state.loading || state.saving || state.testing) return;
    const error = jevDraftError(state.draft);
    if (error) { dispatch({ type: 'test-error', error }); return; }
    dispatch({ type: 'test-start' });
    try {
      const result = await jevSkillApi.test(jevPayload(state.draft));
      dispatch({ type: 'tested', result, revision: state.revision });
      await reload();
    } catch (failure) {
      dispatch({ type: 'test-error', error: safeError(failure, state.draft.api_key, tx('s.JevSkillSettings.9')) });
    }
  }

  return {
    ...state, busy: state.loading || state.saving || state.testing,
    reload, save, testConnection, update: patch => dispatch({ type: 'edit', patch }),
  };
}

function Availability({ remote }) {
  const sourceLabel = { secret: tx('s.JevSkillSettings.10'), environment: tx('s.JevSkillSettings.11'), file: tx('s.JevSkillSettings.12'), none: tx('s.JevSkillSettings.13') };
  return (
    <div className="jev-settings__availability" aria-live="polite">
      <div className="jev-settings__facts">
        <div><small>Availability</small><strong data-status={remote.availability}>{jevAvailabilityLabel(remote.availability)}</strong></div>
        <div><small>Package</small><strong>{remote.installed ? tx('s.JevSkillSettings.14') : tx('s.JevSkillSettings.15')}</strong></div>
        <div><small>Credential</small><strong>{remote.api_key_configured ? tx('s.JevSkillSettings.16') : tx('s.JevSkillSettings.13')} · {sourceLabel[remote.credential_source] || remote.credential_source}</strong></div>
      </div>
      {!remote.installed && <p>{tx('s.JevSkillSettings.17')}</p>}
      {remote.diagnostic && <p>{remote.diagnostic}</p>}
      {remote.cooldown_until && <p>{tx('s.JevSkillSettings.18')}{formatTime(remote.cooldown_until)}{tx('s.JevSkillSettings.19')}</p>}
      {remote.migrated_from_github && <p>{tx('s.JevSkillSettings.20')}</p>}
    </div>
  );
}

function JevForm({ state }) {
  const { draft, update } = state;
  return (
    <form className="jev-settings__form" onSubmit={state.save}>
      <label className="jev-settings__check">
        <input type="checkbox" checked={draft.enabled} onChange={event => update({ enabled: event.target.checked })} />
        <span>{tx('s.JevSkillSettings.21')}</span>
      </label>
      <div className="jev-settings__fields">
        <label className="jev-settings__field"><span className="ds-mono-label">{tx('s.JevSkillSettings.22')}</span>
          <select className="form-control" value={draft.mode} onChange={event => update({ mode: event.target.value })}>
            <option value="shadow">{tx('s.JevSkillSettings.23')}</option><option value="assist">{tx('s.JevSkillSettings.24')}</option>
          </select>
        </label>
        <label className="jev-settings__field"><span className="ds-mono-label">{tx('s.JevSkillSettings.25')}</span>
          <input className="form-control" required value={draft.model} onChange={event => update({ model: event.target.value })} spellCheck={false} />
        </label>
      </div>
      <p className="jev-settings__hint">{tx('s.JevSkillSettings.26')}</p>
      <fieldset className="jev-settings__scopes">
        <legend>{tx('s.JevSkillSettings.27')}</legend>
        <div>{JEV_SCOPES.map(([value, label]) => (
          <label className="jev-settings__check" key={value}>
            <input type="checkbox" checked={draft.scopes.includes(value)} onChange={event => update({ scopes: event.target.checked ? [...draft.scopes, value] : draft.scopes.filter(scope => scope !== value) })} />
            <span>{label}</span>
          </label>
        ))}</div>
      </fieldset>
      {!draft.scopes.length && <p className="jev-settings__hint">{tx('s.JevSkillSettings.28')}</p>}
      <KeyField state={state} />
      <details className="jev-settings__advanced">
        <summary>{tx('s.JevSkillSettings.29')}</summary>
        <div className="jev-settings__fields">
          <label className="jev-settings__field"><span className="ds-mono-label">{tx('s.JevSkillSettings.30')}</span>
            <input className="form-control" type="number" min="0.5" max="1" step="0.01" required value={draft.min_confidence} onChange={event => update({ min_confidence: event.target.value })} />
          </label>
          <label className="jev-settings__field"><span className="ds-mono-label">{tx('s.JevSkillSettings.31')}</span>
            <input className="form-control" type="number" min="500" max="30000" step="1" required value={draft.timeout_ms} onChange={event => update({ timeout_ms: event.target.value })} />
          </label>
        </div>
      </details>
      <div className="jev-settings__actions">
        <span className="jev-settings__hint">{Object.keys(state.dirty).length ? tx('s.JevSkillSettings.32') : tx('s.JevSkillSettings.33')}</span>
        <div>
          <button className="btn btn-secondary" disabled={state.busy || !state.remote.installed} aria-busy={state.testing} onClick={state.testConnection} type="button">
            {state.testing ? <LoaderCircle aria-hidden="true" size={14} className="spin-animation" /> : <TestTube2 aria-hidden="true" size={14} />} {tx('s.JevSkillSettings.34')}</button>
          <button className="btn btn-primary" disabled={state.busy} aria-busy={state.saving} type="submit">
            {state.saving && <LoaderCircle aria-hidden="true" size={14} className="spin-animation" />} {tx('s.JevSkillSettings.35')}</button>
        </div>
      </div>
      <p className="jev-settings__hint">{tx('s.JevSkillSettings.36')}</p>
      {state.notice && <p className="jev-settings__notice" role="status">{state.notice}</p>}
      {state.testResult && <TestResult result={state.testResult} stale={state.testStale} />}
    </form>
  );
}

function KeyField({ state }) {
  return (
    <div className="jev-settings__key">
      <label className="jev-settings__field"><span className="ds-mono-label">Jev API Key</span>
        <input className="form-control" type="password" autoComplete="new-password" spellCheck={false} value={state.draft.api_key} disabled={state.draft.clear_api_key} onChange={event => state.update({ api_key: event.target.value })} placeholder={state.remote.api_key_configured ? tx('s.JevSkillSettings.37') : tx('s.JevSkillSettings.38')} />
      </label>
      <p className="jev-settings__hint">{tx('s.JevSkillSettings.39')}</p>
      <label className="jev-settings__check">
        <input type="checkbox" checked={state.draft.clear_api_key} onChange={event => state.update({ clear_api_key: event.target.checked })} />
        <span>{tx('s.JevSkillSettings.40')}</span>
      </label>
    </div>
  );
}

function TestResult({ result, stale }) {
  return (
    <div className={`jev-settings__test-result ${result.ok ? 'is-success' : 'is-warning'}`} role="status">
      <strong>{result.ok ? tx('s.JevSkillSettings.41') : tx('s.JevSkillSettings.42')}</strong>
      <span>{result.status}{result.reason ? ` · ${result.reason}` : ''}</span>
      <small>{result.model || '—'} · {result.duration_ms ?? 0} ms</small>
      {stale && <p>{tx('s.JevSkillSettings.43')}</p>}
    </div>
  );
}

function RecentCalls({ calls }) {
  return (
    <div className="jev-settings__history">
      <h4>{tx('s.JevSkillSettings.44')}</h4>
      {!calls.length ? <p className="jev-settings__hint">{tx('s.JevSkillSettings.45')}</p> : (
        <ol>{calls.map((call, index) => (
          <li key={`${call.created_at}:${index}`}>
            <div><strong>{call.status}</strong><time>{formatTime(call.created_at)}</time></div>
            {call.reason && <p>{call.reason}</p>}
            <small>{call.source || 'unknown'} · {call.model || '—'} · {call.duration_ms ?? 0} ms</small>
          </li>
        ))}</ol>
      )}
    </div>
  );
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', withAppTimeZone({ hour12: false }));
}

function safeError(error, key, fallback) {
  const text = error.message || fallback;
  return key.trim() ? text.replaceAll(key.trim(), '[redacted]') : text;
}
