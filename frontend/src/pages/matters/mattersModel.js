// v0.4.0 M2.7：Matter 卡片与事项总览的纯状态归类、筛选与草稿守卫。

export const MATTER_TABS = Object.freeze([
  { id: 'waiting', label: '待我定', tag: 'WAITING' },
  { id: 'in_progress', label: '在推进', tag: 'ACTIVE' },
  { id: 'waiting_others', label: '等别人', tag: 'OTHERS' },
  { id: 'closed', label: '已结', tag: 'CLOSED' },
]);

export const DRAWER_TABS = Object.freeze([
  { id: 'waiting', label: '待我定' },
  { id: 'in_progress', label: '在推进' },
  { id: 'all_open', label: '全部未结' },
]);

const STATUS_META = {
  waiting_user: { label: '待我定', code: 'WAITING', tone: 'warning' },
  open: { label: '待处理', code: 'OPEN', tone: 'warning' },
  in_progress: { label: '推进中', code: 'RUNNING', tone: 'info' },
  waiting_others: { label: '等对方', code: 'OTHERS', tone: 'idle' },
  done: { label: '已完成', code: 'DONE', tone: 'success' },
  dropped: { label: '已放弃', code: 'DROPPED', tone: 'idle' },
};

const ORIGIN_META = {
  inbox_proposal: 'INBOX',
  inbox_chat: 'INBOX',
  owner_chat: 'OWNER',
  issue: 'ISSUE',
  commitment: 'PROMISE',
  schedule: 'CRON',
};

export function matterStatusMeta(status) {
  return STATUS_META[status] || { label: status || '未知', code: String(status || 'OPEN').toUpperCase(), tone: 'idle' };
}

export function matterOriginTag(originKind) {
  return ORIGIN_META[originKind] || String(originKind || 'MATTER').toUpperCase();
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

/** 过期草稿前端硬拦截：只允许未过期、未发送、非空草稿发送。 */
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
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return iso.slice(0, 10);
}

export function discussMatterPrompt(matter) {
  if (!matter) return '';
  const quote = matter.intents?.[0]?.raw_quote || matter.intent_preview || '';
  const snippet = quote ? `\n原话：${quote.slice(0, 160)}` : '';
  return `看一下事项 #${matter.id}「${matter.title}」的当前进展和下一步安排。${snippet}`;
}
