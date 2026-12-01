import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';
const ALERT_TYPE_DISPLAYS = {
  coordinator_stalled: {
    message: tx('s.components.guardianAlertDisplay.1'),
    title: tx('s.components.guardianAlertDisplay.2'),
  },
  digest_flush_stalled: {
    message: tx('s.components.guardianAlertDisplay.3'),
    title: tx('s.components.guardianAlertDisplay.4'),
  },
  guardian_inbox_stalled: {
    message: tx('s.components.guardianAlertDisplay.5'),
    title: tx('s.components.guardianAlertDisplay.6'),
  },
  missed_digest_pending: {
    message: missedDigestPendingMessage,
    title: tx('s.components.guardianAlertDisplay.7'),
  },
  outbox_stalled: {
    message: tx('s.components.guardianAlertDisplay.8'),
    title: tx('s.components.guardianAlertDisplay.9'),
  },
  scheduler_stalled: {
    message: tx('s.components.guardianAlertDisplay.10'),
    title: tx('s.components.guardianAlertDisplay.11'),
  },
};

const REASON_LABELS = {
  digest_pipeline_unavailable: tx('s.components.guardianAlertDisplay.12'),
  missing_digest_target: tx('s.components.guardianAlertDisplay.13'),
  missing_feishu_target: tx('s.components.guardianAlertDisplay.14'),
};

const SEVERITY_LABELS = {
  urgent: tx('s.components.guardianAlertDisplay.15'),
  watch: tx('s.components.guardianAlertDisplay.16'),
};

export function buildGuardianAlertDisplay(alert = {}) {
  if (alert.presentation && typeof alert.presentation === 'object') {
    const presentation = alert.presentation;
    return {
      handling: presentation.handling,
      message: presentation.description,
      meta: [presentation.location, presentation.state_label].filter(Boolean).join(' · '),
      requiresUser: presentation.requires_user === true,
      severityLabel: guardianSeverityLabel(alert.severity),
      title: presentation.title,
      userAction: presentation.user_action,
    };
  }
  const severityLabel = guardianSeverityLabel(alert.severity);
  const display = ALERT_TYPE_DISPLAYS[alert.alert_type] ?? fallbackDisplay();
  const requiresUser = fallbackRequiresUser(alert);
  return {
    handling: requiresUser ? 'user_action_required' : 'pi_handling',
    message: alertMessage(display, alert),
    meta: alertMeta(alert, severityLabel),
    requiresUser,
    severityLabel,
    title: display.title,
    userAction: requiresUser ? tx('s.components.guardianAlertDisplay.17') : tx('s.components.guardianAlertDisplay.18'),
  };
}

export function guardianReasonLabel(reason) {
  const key = cleanText(reason);
  if (key === '') return '';
  if (REASON_LABELS[key]) return REASON_LABELS[key];
  return tx('s.components.guardianAlertDisplay.19');
}

export function guardianSeverityLabel(severity) {
  const key = cleanText(severity) || 'watch';
  return SEVERITY_LABELS[key] ?? tx('s.components.guardianAlertDisplay.16');
}

function alertMessage(display, alert) {
  return typeof display.message === 'function' ? display.message(alert) : display.message;
}

function missedDigestPendingMessage(alert) {
  const reason = guardianReasonLabel(alertReason(alert)) || tx('s.components.guardianAlertDisplay.20');
  return tx('s.components.guardianAlertDisplay.21', { reason });
}

function alertReason(alert) {
  const evidence = alert?.evidence;
  if (evidence && !Array.isArray(evidence) && typeof evidence === 'object') {
    return evidence.reason;
  }
  return reasonFromMessage(alert?.message);
}

function reasonFromMessage(message) {
  const text = cleanText(message);
  const reason = text.split(':').pop()?.trim() ?? '';
  return reason.includes('_') ? reason : '';
}

function alertMeta(alert, severityLabel) {
  const parts = [
    tx('s.components.guardianAlertDisplay.22', { projectScope: projectScope(alert?.project_id) }),
    tx('s.components.guardianAlertDisplay.23', { severityLabel }),
    alert?.issue_id ? `issue #${alert.issue_id}` : '',
    alert?.watchdog_seen_at ? `seen ${formatDate(alert.watchdog_seen_at)}` : '',
  ].filter(Boolean);
  return parts.join(' · ');
}

function projectScope(projectId) {
  const value = cleanText(projectId);
  return value === '' || value === '-' ? tx('s.components.guardianAlertDisplay.24') : tx('s.components.guardianAlertDisplay.25', { value });
}

function fallbackDisplay() {
  return {
    message: tx('s.components.guardianAlertDisplay.26'),
    title: tx('s.components.guardianAlertDisplay.27'),
  };
}

function fallbackRequiresUser(alert) {
  const type = cleanText(alert?.alert_type);
  if (['scheduler_stalled', 'pi_runtime_down', 'approval_fast_path_error'].includes(type)) return true;
  if (/connect|provider|auth|unavailable/i.test(type) && type !== 'issue_watchdog_runnable_without_runtime') return true;
  const retries = Number(alert?.retry_count || 0);
  const maximum = Number(alert?.max_retry_count || 0);
  return maximum > 0 && retries >= maximum;
}

function formatDate(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}
