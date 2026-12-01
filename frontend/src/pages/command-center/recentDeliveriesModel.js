import {
  deliveryTone,
  handoffRouteFromHash,
  safeExternalUrl,
} from '../handoffPageModel.js';
import { tx } from '../../i18n/tx.js';

const MODE_META = {
  local_changes: { label: tx('s.command-center.recentDeliveriesModel.1'), operation: tx('s.command-center.recentDeliveriesModel.2') },
  branch_commit: { label: tx('s.command-center.recentDeliveriesModel.3'), operation: 'Commit' },
  push: { label: tx('s.command-center.recentDeliveriesModel.4'), operation: 'Push' },
  draft_pr: { label: tx('s.command-center.recentDeliveriesModel.5'), operation: 'Pull request' },
  ready_pr: { label: tx('s.command-center.recentDeliveriesModel.6'), operation: 'Pull request' },
  deploy: { label: tx('s.command-center.recentDeliveriesModel.7'), operation: 'Deploy' },
  release: { label: tx('s.command-center.recentDeliveriesModel.8'), operation: 'Release' },
};

const STATUS_LABELS = {
  delivered: tx('s.command-center.recentDeliveriesModel.9'),
  delivering: tx('s.command-center.recentDeliveriesModel.10'),
  draft: tx('s.command-center.recentDeliveriesModel.11'),
  failed: tx('s.command-center.recentDeliveriesModel.12'),
  ready: tx('s.command-center.recentDeliveriesModel.13'),
  superseded: tx('s.command-center.recentDeliveriesModel.14'),
};

const REVIEW_LABELS = {
  approved: tx('s.command-center.recentDeliveriesModel.15'),
  changes_requested: tx('s.command-center.recentDeliveriesModel.16'),
  not_applicable: tx('s.command-center.recentDeliveriesModel.17'),
  not_requested: tx('s.command-center.recentDeliveriesModel.18'),
  pending: tx('s.command-center.recentDeliveriesModel.19'),
};

export function recentDeliveryView(item) {
  const delivery = item?.delivery || {};
  const mode = delivery.mode || 'unknown';
  const modeMeta = MODE_META[mode] || { label: mode, operation: 'Delivery' };
  const status = item?.delivery_status?.overall || item?.status || 'draft';
  const refs = deliveryRefs(delivery);
  const evidenceCount = normalizedCount(item?.evidence_count);
  const riskCount = normalizedCount(item?.risk_count);
  const reviewState = item?.review?.state || 'not_requested';
  return {
    detailRoute: recentDeliveryDetailRoute(item),
    evidenceCount,
    evidencePassed: false,
    evidenceLabel: tx('s.command-center.recentDeliveriesModel.20', { evidenceCount }),
    externalHref: safeExternalUrl(delivery.url || delivery.external_url),
    mode,
    modeLabel: modeMeta.label,
    operationLabel: modeMeta.operation,
    primaryRef: refs.at(-1)?.value || item?.id || '',
    refs,
    reviewLabel: REVIEW_LABELS[reviewState] || reviewState,
    reviewState,
    riskCount,
    riskLabel: riskCount === 0 ? tx('s.command-center.recentDeliveriesModel.21') : tx('s.command-center.recentDeliveriesModel.22', { riskCount }),
    status,
    statusLabel: STATUS_LABELS[status] || status,
    statusTone: deliveryTone(status),
  };
}

export function recentDeliveryDetailRoute(item) {
  const route = handoffRouteFromHash(item?.links?.view);
  return route?.handoffId === item?.id ? route : null;
}

function deliveryRefs(delivery) {
  return [
    ['Working tree', delivery.working_tree_ref],
    ['Branch', delivery.branch_ref],
    ['Commit', delivery.commit_ref],
    ['Remote', delivery.remote_ref],
    ['Pull request', delivery.pull_request_ref],
    ['Revision', delivery.revision_ref],
    ['Deployment', delivery.deployment_ref],
    ['Version', delivery.version],
    ['Release', delivery.release_ref],
  ].flatMap(([label, value]) => value ? [{ label, value }] : []);
}

function normalizedCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}
