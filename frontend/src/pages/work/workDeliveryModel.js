import { tx } from '../../i18n/tx.js';
const MODE_META = {
  local_changes: {
    label: tx('s.work.workDeliveryModel.1'),
    summary: tx('s.work.workDeliveryModel.2'),
  },
  branch_commit: {
    label: tx('s.work.workDeliveryModel.3'),
    summary: tx('s.work.workDeliveryModel.4'),
  },
  push: {
    label: tx('s.work.workDeliveryModel.5'),
    summary: tx('s.work.workDeliveryModel.6'),
  },
  draft_pr: {
    label: tx('s.work.workDeliveryModel.7'),
    summary: tx('s.work.workDeliveryModel.8'),
  },
  ready_pr: {
    label: tx('s.work.workDeliveryModel.9'),
    summary: tx('s.work.workDeliveryModel.10'),
  },
  deploy: {
    label: tx('s.work.workDeliveryModel.11'),
    summary: tx('s.work.workDeliveryModel.12'),
  },
  release: {
    label: tx('s.work.workDeliveryModel.13'),
    summary: tx('s.work.workDeliveryModel.14'),
  },
};

const MODE_META_EN = {
  local_changes: { label: 'Local change snapshot', summary: 'The attributable code changes for this Work are recorded. The Handoff itself did not create a commit, push, or deployment.' },
  branch_commit: { label: 'Local branch and commit', summary: 'An auditable local branch and commit were created for this Work. This does not mean they were pushed.' },
  push: { label: 'Push to remote', summary: 'The code for this Work was pushed to a remote ref.' },
  draft_pr: { label: 'Draft PR', summary: 'A draft PR was created and still needs work or review.' },
  ready_pr: { label: 'PR awaiting review', summary: 'The PR is ready for review or merge.' },
  deploy: { label: 'Deployment', summary: 'The deployment delivery and environment reference are recorded.' },
  release: { label: 'Release', summary: 'The release and version reference are recorded.' },
};

const STATUS_LABELS = {
  delivered: tx('s.work.workDeliveryModel.15'),
  delivering: tx('s.work.workDeliveryModel.16'),
  draft: tx('s.work.workDeliveryModel.17'),
  failed: tx('s.work.workDeliveryModel.18'),
  ready: tx('s.work.workDeliveryModel.19'),
  superseded: tx('s.work.workDeliveryModel.20'),
};

const STATUS_LABELS_EN = {
  delivered: 'Delivered', delivering: 'Delivering', draft: 'Delivery credential incomplete',
  failed: 'Delivery failed', ready: 'Delivery credential ready', superseded: 'Superseded',
};

const ACTION_LABELS = {
  commit: tx('s.work.workDeliveryModel.21'),
  deploy: tx('s.work.workDeliveryModel.22'),
  pull_request: tx('s.work.workDeliveryModel.23'),
  open_pull_request: tx('s.work.workDeliveryModel.23'),
  push: tx('s.work.workDeliveryModel.24'),
  release: tx('s.work.workDeliveryModel.25'),
  tracker_update: tx('s.work.workDeliveryModel.26'),
};

const ACTION_LABELS_EN = {
  commit: 'create a commit', deploy: 'complete deployment', open_pull_request: 'create a PR',
  pull_request: 'create a PR',
  push: 'push code', release: 'complete the release', tracker_update: 'update the external task',
};

export function workDeliveryView({ detail, evidence = [], language = 'zh-CN', work = null } = {}) {
  const handoff = detail?.handoff || null;
  if (!handoff || (work?.id && handoff.work_id !== work.id)) return emptyDeliveryView(work, language);
  const mode = handoff.delivery?.mode || 'unknown';
  const english = language === 'en-US';
  const meta = (english ? MODE_META_EN : MODE_META)[mode] || { label: mode, summary: tx('s.work.workDeliveryModel.27') };
  const status = detail?.delivery_status?.overall || handoff.status || 'draft';
  const linkedIDs = new Set(Array.isArray(handoff.evidence_ids) ? handoff.evidence_ids : []);
  const linkedEvidence = evidence.filter(item => linkedIDs.has(item?.id));
  const passedEvidence = linkedEvidence.filter(item => item?.status === 'passed').length;
  const failedEvidence = linkedEvidence.filter(item => item?.status === 'failed').length;
  const unpassedEvidence = linkedEvidence.filter(item => item?.status !== 'passed').length;
  const risks = Array.isArray(handoff.risks) ? handoff.risks : [];
  const highRiskCount = risks.filter(risk => risk?.severity === 'high' || risk?.severity === 'critical').length;
  const requiredActions = Array.isArray(handoff.delivery_actions)
    ? handoff.delivery_actions.filter(action => action?.required)
    : [];
  const pendingActions = requiredActions.filter(action => actionOutcome(detail, action) !== 'succeeded');
  const milestones = deliveryMilestones(detail, evidence, language);
  const missingEvidence = linkedIDs.size - linkedEvidence.length;
  const reviewState = handoff.review?.state || 'not_requested';
  const modeAction = { branch_commit: 'commit', push: 'push', draft_pr: 'pull_request', ready_pr: 'pull_request', deploy: 'deploy', release: 'release' }[mode];
  const modeConfirmed = !modeAction || (handoff.delivery_actions || []).some(action => action.action === modeAction && actionOutcome(detail, action) === 'succeeded');

  return {
    changedFileCount: Array.isArray(handoff.changed_files) ? handoff.changed_files.length : 0,
    deliverySummary: status === 'failed' ? (tx('s.work.workDeliveryModel.28'))
      : pendingActions.length > 0 || !['ready', 'delivered'].includes(status)
        ? (tx('s.work.workDeliveryModel.29'))
        : !modeConfirmed ? (tx('s.work.workDeliveryModel.30'))
          : mode === 'local_changes' && handoff.changed_files?.length === 0 ? (tx('s.work.workDeliveryModel.31')) : meta.summary,
    changeSummary: handoff.summary || (tx('s.work.workDeliveryModel.32')),
    milestones,
    unverified: deliveryUnverified(detail, evidence, language),
    missingEvidence,
    evidenceFailed: failedEvidence,
    evidenceLinked: linkedIDs.size,
    evidenceLoaded: linkedEvidence.length,
    evidencePassed: passedEvidence,
    highRiskCount,
    mode,
    modeLabel: mode === 'local_changes' && handoff.changed_files?.length === 0 ? (tx('s.work.workDeliveryModel.33')) : meta.label,
    nextAction: nextDeliveryAction({ failedEvidence, unpassedEvidence, highRiskCount, language, linkedCount: linkedIDs.size, missingEvidence, pendingActions, reviewState, status, work }),
    riskCount: risks.length,
    status,
    statusLabel: (english ? STATUS_LABELS_EN : STATUS_LABELS)[status] || status,
  };
}

export function deliveryEvidenceRows(detail, evidence = []) {
  const ids = Array.isArray(detail?.handoff?.evidence_ids) ? detail.handoff.evidence_ids : [];
  const byID = new Map(evidence.map(item => [item?.id, item]));
  return ids.map(id => {
    const item = byID.get(id);
    return {
      id,
      kind: item?.kind || evidenceKindFromID(id),
      loaded: Boolean(item),
      status: item?.status || 'linked',
      summary: item?.decisive_summary || (tx('s.work.workDeliveryModel.34')),
      observedAt: item?.observed_at || item?.completed_at || '',
    };
  });
}

export function deliveryRefRows(handoff) {
  const delivery = handoff?.delivery || {};
  return [
    [tx('s.work.workDeliveryModel.35'), delivery.branch_ref],
    ['Commit', delivery.commit_ref],
    [tx('s.work.workDeliveryModel.36'), delivery.remote_ref],
    ['Pull request', delivery.pull_request_ref],
    [tx('s.work.workDeliveryModel.11'), delivery.deployment_ref],
    [tx('s.work.workDeliveryModel.37'), delivery.environment],
    [tx('s.work.workDeliveryModel.38'), delivery.version],
    [tx('s.work.workDeliveryModel.13'), delivery.release_ref],
    [tx('s.work.workDeliveryModel.39'), delivery.working_tree_ref],
  ].flatMap(([label, value]) => value ? [{ label, value }] : []);
}

export function deliveryHistoryLabel(item, language = 'zh-CN') {
  const issue = item?.issue;
  const revision = Number(item?.revision ?? 0);
  const english = language === 'en-US';
  return {
    issueLabel: issue?.id ? `Issue #${issue.id}` : item?.work_id || (tx('s.work.workDeliveryModel.40')),
    revisionLabel: revision > 0 ? (english ? `Revision ${revision + 1}` : tx('s.work.workDeliveryModel.41', { value: revision + 1 })) : (tx('s.work.workDeliveryModel.42')),
    statusLabel: (english ? STATUS_LABELS_EN : STATUS_LABELS)[item?.delivery_status?.overall || item?.status] || item?.status || (tx('s.work.workDeliveryModel.43')),
  };
}

function emptyDeliveryView(work) {
  return {
    changedFileCount: 0,
    deliverySummary: work?.status === 'done'
      ? (tx('s.work.workDeliveryModel.44'))
      : (tx('s.work.workDeliveryModel.45')),
    evidenceFailed: 0,
    evidenceLinked: 0,
    evidenceLoaded: 0,
    evidencePassed: 0,
    highRiskCount: 0,
    mode: '',
    modeLabel: tx('s.work.workDeliveryModel.46'),
    nextAction: work?.status === 'done' ? (tx('s.work.workDeliveryModel.47')) : (tx('s.work.workDeliveryModel.48')),
    riskCount: 0,
    status: 'missing',
    statusLabel: tx('s.work.workDeliveryModel.49'),
  };
}

function nextDeliveryAction({ failedEvidence, unpassedEvidence, highRiskCount, language, linkedCount, missingEvidence, pendingActions, reviewState, status, work }) {
  const english = language === 'en-US';
  if (status === 'failed') return tx('s.work.workDeliveryModel.50');
  if (highRiskCount > 0) return tx('s.work.workDeliveryModel.51');
  if (failedEvidence > 0) return tx('s.work.workDeliveryModel.52');
  if (unpassedEvidence > 0) return tx('s.work.workDeliveryModel.53');
  if (missingEvidence > 0 || linkedCount === 0) return tx('s.work.workDeliveryModel.54');
  if (reviewState === 'changes_requested') return tx('s.work.workDeliveryModel.55');
  if (reviewState === 'pending') return tx('s.work.workDeliveryModel.56');
  if (pendingActions.length > 0) {
    const action = (english ? ACTION_LABELS_EN : ACTION_LABELS)[pendingActions[0]?.action] || pendingActions[0]?.action || (tx('s.work.workDeliveryModel.57'));
    return english ? `Wait to ${action}` : tx('s.work.workDeliveryModel.58', { action });
  }
  if (work?.status === 'needs_user') return tx('s.work.workDeliveryModel.59');
  if (!['ready', 'delivered'].includes(status)) return tx('s.work.workDeliveryModel.60');
  return tx('s.work.workDeliveryModel.61');
}

function evidenceKindFromID(id) {
  if (String(id).startsWith('xw:evidence:git:')) return 'git';
  return 'evidence';
}

function actionOutcome(detail, action) {
  return detail?.delivery_status?.actions?.find(item => item.action === action.action && item.source_ref === action.audit_event_ref)?.current_status || action.outcome;
}

export function deliveryMilestones(detail, evidence = [], language = 'zh-CN') {
  const english = language === 'en-US';
  const rows = deliveryEvidenceRows(detail, evidence);
  const checks = rows.filter(row => ['test', 'lint', 'build', 'shell', 'command', 'http', 'browser'].includes(row.kind));
  const checkStatus = !checks.length ? 'unknown' : checks.some(row => row.status === 'failed') ? 'failed'
    : checks.every(row => row.status === 'passed') ? 'succeeded' : 'unknown';
  const statuses = english
    ? { succeeded: 'Confirmed', failed: 'Failed', pending: 'Pending', unknown: 'Not verified', not_recorded: 'Not recorded' }
    : { succeeded: tx('s.work.workDeliveryModel.62'), failed: tx('s.work.workDeliveryModel.63'), pending: tx('s.work.workDeliveryModel.64'), unknown: tx('s.work.workDeliveryModel.65'), not_recorded: tx('s.work.workDeliveryModel.66') };
  const milestones = [
    { key: 'checks', label: tx('s.work.workDeliveryModel.67'), status: checkStatus },
    // Handoff 没有 CI/merge authority，不能从本地测试、PR 或 Work done 推断。
    { key: 'ci', label: 'CI', status: 'not_recorded' },
    { key: 'merge', label: tx('s.work.workDeliveryModel.68'), status: 'not_recorded' },
  ];
  for (const [key, zh, en] of [['commit', tx('s.work.workDeliveryModel.69'), 'Commit'], ['push', tx('s.work.workDeliveryModel.70'), 'Push'], ['deploy', tx('s.work.workDeliveryModel.11'), 'Deployment'], ['release', tx('s.work.workDeliveryModel.13'), 'Release']]) {
    const actions = (detail?.handoff?.delivery_actions || []).filter(action => action.action === key);
    const results = actions.map(action => actionOutcome(detail, action));
    const status = !results.length ? 'not_recorded' : results.includes('failed') ? 'failed'
      : results.every(result => result === 'succeeded') ? 'succeeded' : 'pending';
    milestones.push({ key, label: english ? en : zh, status });
  }
  return milestones.map(item => ({ ...item, value: statuses[item.status] }));
}

function deliveryUnverified(detail, evidence, language) {
  const english = language === 'en-US';
  const rows = deliveryEvidenceRows(detail, evidence);
  const milestones = deliveryMilestones(detail, evidence, language);
  return [
    ...rows.filter(row => row.status !== 'passed').map(row => !row.loaded
      ? (english ? `Checks not loaded: ${row.id}` : tx('s.work.workDeliveryModel.71', { id: row.id }))
      : tx('s.work.workDeliveryModel.72', { kind: row.kind, status: row.status, summary: row.summary })),
    ...(rows.length === 0 ? [tx('s.work.workDeliveryModel.73')] : []),
    tx('s.work.workDeliveryModel.74'),
    ...(milestones.find(row => row.key === 'deploy')?.status !== 'succeeded'
      ? [tx('s.work.workDeliveryModel.75')] : []),
  ];
}
