import { systemApi } from '../api/system.js';
import { assistantApi } from '../api/assistant.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, ShieldAlert, TimerReset, WifiOff } from 'lucide-react';
import {
  selectGuardianAlerts,
  selectSetGuardianAlerts,
  useDataStore,
} from '../store/dataStore';
import { RECONCILE_INTERVAL_MS } from '../utils/stateGuards';
import { buildGuardianAlertDisplay } from './guardianAlertDisplay';
import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

export default function GuardianAlertBanner() {
  const alerts = useDataStore(selectGuardianAlerts);
  const setGuardianAlerts = useDataStore(selectSetGuardianAlerts);
  const status = useGuardianStatus();
  const [ackedIds, setAckedIds] = useState(() => new Set());
  const [ackingId, setAckingId] = useState('');
  const [ackError, setAckError] = useState('');

  const visibleAlerts = useMemo(() => visibleOpenAlerts(alerts, ackedIds), [ackedIds, alerts]);
  const watchdog = status.data?.pi_guardian?.watchdog ?? null;
  const watchdogStale = Boolean(watchdog?.is_stale);

  const refreshAlerts = useCallback(async () => {
    try {
      setGuardianAlerts(await assistantApi.getPiGuardianAlerts());
    } catch {
      setGuardianAlerts([]);
    }
  }, [setGuardianAlerts]);
  const handleRefresh = useCallback(() => {
    refreshAlerts();
    status.reload({ force: true });
  }, [refreshAlerts, status]);
  const handleAck = useCallback(async (id) => {
    setAckingId(id);
    setAckError('');
    try {
      const alert = await assistantApi.ackPiGuardianAlert(id);
      if (alert?.status !== 'open') {
        setAckedIds((current) => new Set(current).add(id));
      }
      await refreshAlerts();
    } catch (error) {
      setAckError(errorMessage(error));
    } finally {
      setAckingId('');
    }
  }, [refreshAlerts]);

  useEffect(() => {
    refreshAlerts();
    const interval = setInterval(refreshAlerts, RECONCILE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [refreshAlerts]);

  if (visibleAlerts.length === 0 && !watchdogStale && !status.error && !ackError) return null;

  return (
    <section className="guardian-alert-stack" aria-label={tx('s.components.GuardianAlertBanner.1')} aria-live="polite">
      {watchdogStale ? <WatchdogStaleBanner loading={status.loading} onRefresh={handleRefresh} watchdog={watchdog} /> : null}
      {visibleAlerts.map((alert) => (
        <GuardianAlertItem alert={alert} acking={ackingId === alert.id} key={alert.id} onAck={handleAck} />
      ))}
      {status.error ? <GuardianStatusError error={status.error} loading={status.loading} onRefresh={handleRefresh} /> : null}
      {ackError ? <p className="guardian-alert-inline-error" role="alert">{tx('s.components.GuardianAlertBanner.2')}{ackError}</p> : null}
    </section>
  );
}

function useGuardianStatus() {
  const [state, setState] = useState({ data: null, error: '', loading: false });
  const reload = useCallback(async ({ force = false } = {}) => {
    setState((current) => ({ ...current, loading: true }));
    try {
      const data = await systemApi.getSystemStatus({ force });
      setState({ data, error: '', loading: false });
    } catch (error) {
      setState((current) => ({ ...current, error: errorMessage(error), loading: false }));
    }
  }, []);

  useEffect(() => {
    reload();
    const interval = setInterval(reload, RECONCILE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [reload]);

  return { ...state, reload };
}

function GuardianAlertItem({ alert, acking, onAck }) {
  const urgent = alert.severity === 'urgent';
  const display = buildGuardianAlertDisplay(alert);
  return (
    <article className={`guardian-alert-banner ${urgent ? 'urgent' : 'watch'}`}>
      <div className="guardian-alert-icon"><ShieldAlert size={16} /></div>
      <div className="guardian-alert-body">
        <div className="guardian-alert-title-row">
          <strong>{display.title}</strong>
          <span className={`guardian-alert-severity ${urgent ? 'urgent' : ''}`}>{display.severityLabel}</span>
        </div>
        <p>{display.message}</p>
        {display.userAction ? <p className="guardian-alert-user-action"><strong>{tx('s.components.GuardianAlertBanner.3')}</strong>{display.userAction}</p> : null}
        <small>{display.meta}</small>
      </div>
      <button className="guardian-alert-action" disabled={acking} onClick={() => onAck(alert.id)} type="button">
        {acking ? <Loader2 className="animate-spin" size={14} /> : <CheckCircle2 size={14} />}{tx('s.components.GuardianAlertBanner.4')}</button>
    </article>
  );
}

function WatchdogStaleBanner({ loading, onRefresh, watchdog }) {
  const staleAfter = watchdog?.stale_after ? tx('s.components.GuardianAlertBanner.5', { formatDate: formatDate(watchdog.stale_after) }) : tx('s.components.GuardianAlertBanner.6');
  const lastSeen = watchdog?.last_seen ? tx('s.components.GuardianAlertBanner.7', { formatDate: formatDate(watchdog.last_seen) }) : tx('s.components.GuardianAlertBanner.8');
  return (
    <article className="guardian-alert-banner stale">
      <div className="guardian-alert-icon"><TimerReset size={16} /></div>
      <div className="guardian-alert-body">
        <div className="guardian-alert-title-row"><strong>{tx('s.components.GuardianAlertBanner.9')}</strong></div>
        <p>{tx('s.components.GuardianAlertBanner.10')}</p>
        <small>{lastSeen} · {staleAfter}</small>
      </div>
      <button className="guardian-alert-action" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw className={loading ? 'animate-spin' : ''} size={14} />{tx('s.components.GuardianAlertBanner.11')}</button>
    </article>
  );
}

function GuardianStatusError({ error, loading, onRefresh }) {
  return (
    <article className="guardian-alert-banner degraded">
      <div className="guardian-alert-icon"><WifiOff size={16} /></div>
      <div className="guardian-alert-body">
        <div className="guardian-alert-title-row"><strong>{tx('s.components.GuardianAlertBanner.12')}</strong></div>
        <p>{tx('s.components.GuardianAlertBanner.13')}</p>
        <small>{error}</small>
      </div>
      <button className="guardian-alert-action" disabled={loading} onClick={onRefresh} type="button">
        <RefreshCw className={loading ? 'animate-spin' : ''} size={14} />{tx('s.components.GuardianAlertBanner.14')}</button>
    </article>
  );
}

function visibleOpenAlerts(alerts, ackedIds) {
  if (!Array.isArray(alerts)) return [];
  return alerts
    .filter((alert) => alert?.status === 'open' && alert.ui_visible !== 0 && !ackedIds.has(alert.id))
    .filter((alert) => buildGuardianAlertDisplay(alert).requiresUser)
    .sort((left, right) => alertRank(left) - alertRank(right));
}

function alertRank(alert) {
  return alert?.severity === 'urgent' ? 0 : 1;
}

function formatDate(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error || 'unknown error');
}
