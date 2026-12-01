import { tx } from '../../i18n/tx.js';
// TD-9 第 3 节：记忆页的纯函数。层、权威、来源、范围的展示与每类记忆可用的操作都在这里决定。

export const CATEGORY_TABS = [
  { id: '', label: tx('s.memory.memoryPageModel.1') },
  { id: 'fact', label: tx('s.memory.memoryPageModel.2') },
  { id: 'episode', label: tx('s.memory.memoryPageModel.3') },
  { id: 'procedure', label: tx('s.memory.memoryPageModel.4') },
];

export const AUTHORITY_OPTIONS = [
  { id: 'user_explicit', label: tx('s.memory.memoryPageModel.5') },
  { id: 'source_inferred', label: tx('s.memory.memoryPageModel.6') },
  { id: 'evidence_backed', label: tx('s.memory.memoryPageModel.7') },
  { id: 'advisory', label: tx('s.memory.memoryPageModel.8') },
];

export const SCOPE_OPTIONS = [
  { id: 'global', label: tx('s.memory.memoryPageModel.9') },
  { id: 'project', label: tx('s.memory.memoryPageModel.10') },
  { id: 'person', label: tx('s.memory.memoryPageModel.11') },
  { id: 'inbox_chat', label: tx('s.memory.memoryPageModel.12') },
];

export const STATUS_OPTIONS = [
  { id: 'active', label: tx('s.memory.memoryPageModel.13') },
  { id: 'disabled', label: tx('s.memory.memoryPageModel.14') },
  { id: 'expired', label: tx('s.memory.memoryPageModel.15') },
];

export const PENDING_STATUS = 'pending_review';

export const DEFAULT_FILTERS = { q: '', category: '', authority: '', scope: '', status: '' };

// 与后端 memoryPolicy.ts 的 MEMORY_CATEGORY_BY_KIND 一致；接口已返回 category 时以接口为准。
const CATEGORY_BY_KIND = {
  user_preference: 'fact', project_preference: 'fact', constraint: 'fact', person_fact: 'fact', project_fact: 'fact',
  decision: 'episode', episode: 'episode', commitment: 'episode',
  workflow: 'procedure', debugging_pattern: 'procedure', resolution: 'procedure',
};

// TD-9 4.3：导入可用的 kind。
export const IMPORT_KINDS = [
  'user_preference', 'project_preference', 'decision', 'debugging_pattern', 'resolution', 'workflow', 'constraint',
  'person_fact', 'project_fact', 'episode',
];

const labelOf = (options, id) => options.find(option => option.id === id)?.label || '';

export function memoryCategory(item) {
  return item?.category || CATEGORY_BY_KIND[String(item?.kind || '').toLowerCase()] || '';
}

export function categoryLabel(item) {
  return labelOf(CATEGORY_TABS, memoryCategory(item)) || tx('s.memory.memoryPageModel.16');
}

export function authorityLabel(authority) {
  return labelOf(AUTHORITY_OPTIONS, authority) || authority || tx('s.memory.memoryPageModel.8');
}

export function isManaged(item) {
  return Boolean(item?.managed_by);
}

export function isInferred(item) {
  return item?.authority === 'source_inferred' && !isManaged(item);
}

export function isDisabled(item) {
  return Number(item?.disabled) === 1;
}

export function isExpired(item, now = new Date()) {
  const time = Date.parse(item?.expires_at || '');
  return Number.isFinite(time) && time <= now.getTime();
}

export function statusOf(item, now = new Date()) {
  if (isDisabled(item)) return { id: 'disabled', label: tx('s.memory.memoryPageModel.14'), tone: 'muted' };
  if (isExpired(item, now)) return { id: 'expired', label: tx('s.memory.memoryPageModel.15'), tone: 'muted' };
  if (isInferred(item)) return { id: PENDING_STATUS, label: tx('s.memory.memoryPageModel.17'), tone: 'warning' };
  return { id: 'active', label: tx('s.memory.memoryPageModel.13'), tone: 'success' };
}

/**
 * TD-9 3.3 的操作表：
 * - 受管记忆（managed_by = autonomy_rule）只有"撤销"，规则已回到问我（记忆已停用）时没有操作；
 * - 推断记忆：确认（可先编辑）、否决、停用、Pin；
 * - 其他：编辑（保存）、停用 / 启用、Pin、遗忘。
 * "查看历史"对任意记忆都在，不计入这里。
 */
export function memoryActions(item) {
  if (isManaged(item)) return isDisabled(item) ? [] : ['revoke'];
  const pin = Number(item?.pinned) === 1 ? [] : ['pin'];
  if (isInferred(item)) return ['confirm', 'reject', isDisabled(item) ? 'enable' : 'disable', ...pin];
  return ['save', isDisabled(item) ? 'enable' : 'disable', ...pin, 'forget'];
}

export function canEditContent(item) {
  return !isManaged(item);
}

export const ACTION_LABELS = {
  revoke: tx('s.memory.memoryPageModel.18'), confirm: tx('s.memory.memoryPageModel.19'), reject: tx('s.memory.memoryPageModel.20'), save: tx('s.memory.memoryPageModel.21'), enable: tx('s.memory.memoryPageModel.22'), disable: tx('s.memory.memoryPageModel.23'), pin: 'Pin', forget: tx('s.memory.memoryPageModel.24'),
};

/** 推断记忆的会话引用 `chatID#eventRefs` → 会话 id；无法解析时为 0。 */
export function inferredChatId(item) {
  if (item?.citation_type !== 'inbox_chat') return 0;
  const id = Number(String(item.citation_id || '').split('#')[0]);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function shortDate(value) {
  const text = String(value || '');
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text;
}

/**
 * TD-9 3.2 的来源列：
 * - 推断：来源插件 · 会话名 · 日期，可跳到消息页的对应会话；
 * - 经验：issue / run 引用（有 citation_url 时可点）；
 * - 导入：原文件路径；
 * - 受管：放权规则。
 */
export function memorySource(item) {
  if (isManaged(item)) {
    return { kind: 'rule', text: item.citation_label || tx('s.memory.memoryPageModel.25', { source_id: item.source_id }), ruleId: item.source_id };
  }
  if (item?.authority === 'source_inferred') {
    const text = [item.source_id, item.citation_label, shortDate(item.created_at)].filter(Boolean).join(' · ');
    return { kind: 'inbox', text: text || tx('s.memory.memoryPageModel.26'), chatId: inferredChatId(item) };
  }
  if (String(item?.source_type || '').startsWith('import:')) {
    return { kind: 'import', text: item.citation_label || item.citation_id || item.source_type };
  }
  const ref = [item?.citation_type, item?.citation_id].filter(Boolean).join(' #');
  const text = item?.citation_label || ref || [item?.source_type, item?.source_id].filter(Boolean).join(':') || '-';
  return { kind: item?.authority === 'evidence_backed' ? 'evidence' : 'other', text, url: safeUrl(item?.citation_url) };
}

function safeUrl(value) {
  const text = String(value || '');
  return /^https?:\/\//i.test(text) ? text : '';
}

/** TD-9 3.2 的范围列：全局 / 项目名 / 人 / 会话名。 */
export function scopeText(item, projects = []) {
  const id = String(item?.scope_id || '');
  if (item?.scope === 'project') {
    const project = (projects || []).find(entry => String(entry.id) === id);
    return tx('s.memory.memoryPageModel.27', { value: project?.name || id || '-' });
  }
  if (item?.scope === 'person') return tx('s.memory.memoryPageModel.28', { value: id.split(':').slice(1).join(':') || id || '-' });
  if (item?.scope === 'inbox_chat') return tx('s.memory.memoryPageModel.29', { value: item.citation_label || id || '-' });
  if (!item?.scope || item.scope === 'global') return tx('s.memory.memoryPageModel.9');
  return `${item.scope}${id ? ` · ${id}` : ''}`;
}

export function memoryMeta(item) {
  const parts = [tx('s.memory.memoryPageModel.30', { value: Number(item?.occurrence_count) || 1 })];
  const seen = shortDate(item?.last_seen_at || item?.updated_at);
  if (seen) parts.push(tx('s.memory.memoryPageModel.31', { seen }));
  if (item?.expires_at) parts.push(tx('s.memory.memoryPageModel.32', { shortDate: shortDate(item.expires_at) }));
  if (Number(item?.pinned) === 1) parts.push(tx('s.memory.memoryPageModel.33'));
  return parts;
}

/** 列表接口的筛选参数；"待确认"快捷筛选即 status = pending_review。 */
export function listFilter(filters) {
  const output = {};
  for (const key of ['q', 'category', 'authority', 'scope', 'status']) {
    const value = String(filters?.[key] || '').trim();
    if (value) output[key] = value;
  }
  return output;
}

/** 批量"全部确认"只针对筛选结果里仍待确认的推断记忆。 */
export function bulkConfirmTargets(items) {
  return (items || []).filter(item => isInferred(item) && !isDisabled(item));
}

/** 批量"全部停用"跳过受管记忆（只能经规则撤销）与已停用的。 */
export function bulkDisableTargets(items) {
  return (items || []).filter(item => !isManaged(item) && !isDisabled(item));
}

export function contentDraft(item) {
  return String(item?.content || '');
}

export function draftChanged(item, draft) {
  return typeof draft === 'string' && draft.trim() !== '' && draft.trim() !== contentDraft(item).trim();
}

export function exportFilename(now = new Date()) {
  return `xuanwu-memory-${now.toISOString().slice(0, 10)}.md`;
}

export function originLabel(origin) {
  return origin === 'codex' ? 'Codex' : origin === 'claude_code' ? 'Claude Code' : origin || '-';
}

/** 导入候选收进来时只带改过的字段。 */
export function importEdits(candidate, draft) {
  const edits = {};
  const content = String(draft?.content ?? candidate.content).trim();
  if (content && content !== String(candidate.content).trim()) edits.content = content;
  const kind = String(draft?.kind ?? candidate.suggested_kind);
  if (kind && kind !== candidate.suggested_kind) edits.kind = kind;
  return edits;
}

export function historyRows(entries) {
  return (Array.isArray(entries) ? entries : []).slice().reverse().map(entry => ({
    key: `${entry.memory_id}:${entry.revision}`,
    revision: entry.revision,
    operation: entry.operation,
    at: shortDate(entry.recorded_at),
    content: String(entry.snapshot?.content || ''),
    authority: authorityLabel(entry.snapshot?.authority),
  }));
}

// 导入页（参照朱雀 ImportMemory）：Codex 的候选绝大多数是"历史任务"回顾，又长又杂；
// 偏好、用户画像、通用技巧这类少而有用，默认先看它们。
export const IMPORT_GROUPS = [
  { id: 'core', label: tx('s.memory.memoryPageModel.34') },
  { id: 'history', label: tx('s.memory.memoryPageModel.35') },
  { id: '', label: tx('s.memory.memoryPageModel.1') },
];

export const DEFAULT_IMPORT_FILTERS = { group: 'core', project: '', q: '' };

/** 正文超过这个长度默认折叠，只显示开头。 */
export const IMPORT_PREVIEW_CHARS = 280;

export function importGroup(candidate) {
  return String(candidate?.section || '').startsWith('历史任务') ? 'history' : 'core';
}

/** `/Users/me/Documents/acme/movo-web` → `movo-web`；没有项目时为空。 */
export function importProjectName(hint) {
  const clean = String(hint || '').trim().replace(/\/+$/, '');
  return clean ? clean.split('/').pop() : '';
}

/** 候选里出现过的项目，按候选数从多到少；空项目记作"不属于项目"。 */
export function importProjectOptions(candidates) {
  const counts = new Map();
  for (const candidate of candidates || []) {
    const name = importProjectName(candidate.project_hint) || NO_PROJECT;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (a[0] === NO_PROJECT) - (b[0] === NO_PROJECT) || b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, count]) => ({ id, label: `${id === NO_PROJECT ? tx('s.memory.memoryPageModel.36') : id} · ${count}` }));
}

export const NO_PROJECT = '__none__';

export function importGroupCounts(candidates) {
  const counts = { core: 0, history: 0, '': 0 };
  for (const candidate of candidates || []) {
    counts[importGroup(candidate)] += 1;
    counts[''] += 1;
  }
  return counts;
}

export function filterImportCandidates(candidates, filters = DEFAULT_IMPORT_FILTERS) {
  const q = String(filters.q || '').trim().toLowerCase();
  return (candidates || []).filter(candidate => {
    if (filters.group && importGroup(candidate) !== filters.group) return false;
    if (filters.project) {
      const name = importProjectName(candidate.project_hint) || NO_PROJECT;
      if (name !== filters.project) return false;
    }
    if (!q) return true;
    return [candidate.content, candidate.section, candidate.file, candidate.project_hint]
      .some(value => String(value || '').toLowerCase().includes(q));
  });
}

/** 折叠时只显示开头；返回 { text, clipped }。 */
export function importPreview(content, open = false) {
  const text = String(content || '');
  if (open || text.length <= IMPORT_PREVIEW_CHARS) return { text, clipped: false };
  return { text: `${text.slice(0, IMPORT_PREVIEW_CHARS).trimEnd()}…`, clipped: true };
}
