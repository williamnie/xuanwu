import { tx } from '../../i18n/tx.js';

export const MATTER_TABS = Object.freeze([
  { id: 'waiting', label: tx('matters.tab.waiting'), tag: 'WAITING' },
  { id: 'in_progress', label: tx('matters.tab.inProgress'), tag: 'ACTIVE' },
  { id: 'waiting_others', label: tx('matters.tab.waitingOthers'), tag: 'OTHERS' },
  { id: 'closed', label: tx('matters.tab.closed'), tag: 'CLOSED' },
]);

export const DRAWER_TABS = Object.freeze([
  { id: 'waiting', label: tx('matters.tab.waiting') },
  { id: 'in_progress', label: tx('matters.tab.inProgress') },
  { id: 'all_open', label: tx('matters.tab.allOpen') },
]);

const STATUS_META = {
  waiting_user: { labelKey: 'matters.status.waitingUser', code: 'WAITING', tone: 'warning' },
  open: { labelKey: 'matters.status.open', code: 'OPEN', tone: 'warning' },
  in_progress: { labelKey: 'matters.status.inProgress', code: 'RUNNING', tone: 'info' },
  waiting_others: { labelKey: 'matters.status.waitingOthers', code: 'OTHERS', tone: 'idle' },
  done: { labelKey: 'matters.status.done', code: 'DONE', tone: 'success' },
  dropped: { labelKey: 'matters.status.dropped', code: 'DROPPED', tone: 'idle' },
};

// 来源用大白话（2026-12-07 Web 改版）：消息 / 你说的 / 任务 / 答应过的 / 定时。
const ORIGIN_META = {
  inbox_proposal: 'matters.origin.message',
  inbox_chat: 'matters.origin.message',
  owner_chat: 'matters.origin.owner',
  issue: 'matters.origin.issue',
  commitment: 'matters.origin.commitment',
  schedule: 'matters.origin.schedule',
};

export function matterStatusMeta(status) {
  const found = STATUS_META[status];
  if (found) return { label: tx(found.labelKey), code: found.code, tone: found.tone };
  return { label: status || tx('matters.status.unknown'), code: String(status || 'OPEN').toUpperCase(), tone: 'idle' };
}

export function matterOriginTag(originKind) {
  return ORIGIN_META[originKind] ? tx(ORIGIN_META[originKind]) : tx('matters.origin.other');
}

export function matterTabForStatus(status) {
  if (status === 'waiting_user' || status === 'open') return 'waiting';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'waiting_others') return 'waiting_others';
  return 'closed';
}

export function isMatterOpen(matter) {
  return matter?.status !== 'done' && matter?.status !== 'dropped';
}

export function canSendMatterDraft(draft) {
  if (!draft || draft.stale) return false;
  if (!draft.sendable) return false;
  return String(draft.content || '').trim().length > 0;
}

export function countMattersByTab(matters = []) {
  const counts = { waiting: 0, in_progress: 0, waiting_others: 0, closed: 0, all_open: 0 };
  for (const item of matters) {
    const tab = matterTabForStatus(item.status);
    counts[tab] += 1;
    if (isMatterOpen(item)) counts.all_open += 1;
  }
  return counts;
}

export function filterMatters(matters = [], { tab = 'waiting', scope = 'all', origin = 'all', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return matters.filter((item) => {
    if (tab === 'all_open') {
      if (!isMatterOpen(item)) return false;
    } else if (matterTabForStatus(item.status) !== tab) {
      return false;
    }
    if (scope === 'project' && !item.project_id) return false;
    if (scope === 'personal' && item.project_id) return false;
    if (origin !== 'all' && matterOriginTag(item.origin_kind) !== origin) return false;
    if (needle) {
      const hay = `${item.title || ''} ${item.intent_preview || ''} ${item.project_id || ''} #${item.id}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function availableOriginTags(matters = []) {
  return [...new Set(matters.map((item) => matterOriginTag(item.origin_kind)))].sort();
}

export function formatMatterTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return tx('matters.time.justNow');
  if (diffMin < 60) return tx('matters.time.minutesAgo', { count: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return tx('matters.time.hoursAgo', { count: diffHour });
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return tx('matters.time.daysAgo', { count: diffDay });
  return iso.slice(0, 10);
}

export function discussMatterPrompt(matter) {
  if (!matter) return '';
  const quote = matter.intents?.[0]?.raw_quote || matter.intent_preview || '';
  const snippet = quote ? tx('matters.discuss.quotePrefix', { quote: quote.slice(0, 160) }) : '';
  return tx('matters.discuss.prompt', { id: matter.id, title: matter.title, snippet });
}
