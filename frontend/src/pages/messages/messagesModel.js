// TD-5 第 2 节 / TD-1 11.3：消息页的纯函数模型。组件只做渲染，取值、映射、筛选、时间线拼装都在这里。
import { zonedParts } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

export const NARROW_QUERY = '(max-width: 760px)';
export const RECENT_TRIAGE_COUNT = 20;

/**
 * 玄武对这个会话的态度（档位，TD-1 3.2；人话见 personal-agent-experience 10.3）。
 * '' 表示不在会话上设，按人 / 系统号 / 插件 / 系统默认解析。
 */
export const TIER_OPTIONS = [
  ['', tx('s.messages.messagesModel.1')],
  ['triage', tx('s.messages.messagesModel.2')],
  ['context_only', tx('s.messages.messagesModel.3')],
  ['excluded', tx('s.messages.messagesModel.4')],
];
export const TIER_LABELS = { triage: tx('s.messages.messagesModel.2'), context_only: tx('s.messages.messagesModel.3'), excluded: tx('s.messages.messagesModel.4') };
export const TIER_HINTS = {
  triage: tx('s.messages.messagesModel.5'),
  context_only: tx('s.messages.messagesModel.6'),
  excluded: tx('s.messages.messagesModel.7'),
};
const TIER_FROM_LABELS = { chat: tx('s.messages.messagesModel.8'), person: tx('s.messages.messagesModel.9'), system_account: tx('s.messages.messagesModel.10'), plugin: tx('s.messages.messagesModel.11'), system: tx('s.messages.messagesModel.12') };

/** 会话状态 → status-dot（TD-5 2.2）。tone 对应 spec 5.5 的状态色。 */
const STATE_VIEWS = {
  idle: { label: tx('s.messages.messagesModel.13'), tone: 'muted' },
  collecting: { label: tx('s.messages.messagesModel.14'), tone: 'muted' },
  triaging: { label: tx('s.messages.messagesModel.15'), tone: 'running' },
  waiting_model: { label: tx('s.messages.messagesModel.16'), tone: 'warning' },
  failed: { label: tx('s.messages.messagesModel.17'), tone: 'error' },
};

/** 结论类型 → pill（TD-5 2.2）。reminder 未在 TD-5 列出：与待办同为"等用户处理"，取 warning。 */
const CONCLUSION_VIEWS = {
  reply_draft: { label: 'REPLY DRAFT', text: tx('s.messages.messagesModel.18'), tone: 'warning' },
  todo: { label: 'TODO', text: tx('s.messages.messagesModel.19'), tone: 'warning' },
  reminder: { label: 'REMINDER', text: tx('s.messages.messagesModel.20'), tone: 'warning' },
  triage_issue: { label: 'TRIAGE ISSUE', text: tx('s.messages.messagesModel.21'), tone: 'info' },
  run_skill: { label: 'RUN SKILL', text: tx('s.messages.messagesModel.22'), tone: 'info' },
  ignore: { label: 'IGNORE', text: tx('s.messages.messagesModel.23'), tone: 'muted' },
  remember: { label: 'REMEMBER', text: tx('s.messages.messagesModel.24'), tone: 'muted' },
  needs_review: { label: 'NEEDS REVIEW', text: tx('s.messages.messagesModel.25'), tone: 'error' },
  superseded: { label: 'SUPERSEDED', text: tx('s.messages.messagesModel.26'), tone: 'muted' },
};

const REASON_CODES = ['chitchat', 'notification', 'self_handled', 'irrelevant', 'invalid_output', 'not_covered'];

/** reason 可能是枚举或旧提示词留下的「枚举：说明」：拆成 code 和说明，界面不露英文枚举。 */
export function splitReason(reason) {
  const raw = String(reason || '').trim();
  const [, code = '', text = ''] = /^([a-z_]+)\s*(?:[:：]\s*([\s\S]*))?$/.exec(raw) || [];
  return REASON_CODES.includes(code) ? { code, text: text.trim() } : { code: '', text: raw };
}

export function stateView(state) {
  return STATE_VIEWS[state] || { label: String(state || 'UNKNOWN').toUpperCase(), tone: 'muted' };
}

export function conclusionView(conclusion) {
  return CONCLUSION_VIEWS[conclusion] || { label: String(conclusion || '').toUpperCase(), text: conclusion || '', tone: 'muted' };
}

export function sourceLabel(source) {
  return String(source || '').toUpperCase();
}

export function chatTitle(chat) {
  if (chat?.chat_type === 'group') {
    const key = String(chat.chat_key || '');
    const label = String(chat.label || '').trim();
    if (label && label !== key && label !== `群聊 …${key.slice(-6)}` && label !== `飞书群 …${key.slice(-6)}`) return label;
    const last = chat.last_message;
    const actor = last && !last.is_self && last.actor !== last.sender_key ? String(last.actor || '').trim() : '';
    return actor ? tx('s.messages.messagesModel.27', { actor, id: chat.id }) : tx('s.messages.messagesModel.28', { id: chat.id });
  }
  return chat?.label || chat?.chat_key || tx('s.messages.messagesModel.29', { value: chat?.id ?? '' }).trim();
}

export function chatTypeLabel(chat) {
  if (chat?.chat_type === 'direct') return tx('s.messages.messagesModel.30');
  if (chat?.chat_type === 'group') return tx('s.messages.messagesModel.31');
  return '';
}

export function tierLabel(tier) {
  return TIER_LABELS[tier?.effective] || String(tier?.effective || '');
}

export function tierHint(tier) {
  if (!tier) return '';
  return tier.override ? TIER_FROM_LABELS.chat : (TIER_FROM_LABELS[tier.from] || tx('s.messages.messagesModel.12'));
}

/** 列表元数据行右侧：只数真正要你处理的事（待办、工程活）；没有时只在不是"帮你盯着"的会话上标一下态度。 */
export function chatBadge(chat) {
  const open = Number(chat?.open_items) || 0;
  if (open > 0) return { text: tx('s.messages.messagesModel.32', { open }), tone: 'warning' };
  if (chat?.tier?.effective && chat.tier.effective !== 'triage') return { text: tierLabel(chat.tier), tone: 'muted' };
  return { text: '', tone: 'muted' };
}

/** 系统号会话（钉钉电话等）单独放在"系统通知"里。 */
export function isSystemChat(chat) {
  return chat?.tier?.from === 'system_account';
}

export function chatPreview(chat) {
  const last = chat?.last_message;
  if (!last) return tx('s.messages.messagesModel.33');
  const who = last.is_self ? tx('s.messages.messagesModel.34') : (last.actor || last.sender_key || '');
  const text = String(last.content || '').replace(/\s+/g, ' ').trim();
  return who ? tx('s.messages.messagesModel.35', { who, text }) : text;
}

/** 列表上方三个页签：需要你（有待办 / 工程活）· 全部 · 系统通知。 */
export const CHAT_VIEWS = [['needs', tx('s.messages.messagesModel.36')], ['all', tx('s.messages.messagesModel.37')], ['system', tx('s.messages.messagesModel.38')]];
export const DEFAULT_FILTERS = Object.freeze({ view: 'all' });

export function sourceOptions(chats) {
  return [...new Set((chats || []).map(chat => chat.source).filter(Boolean))].sort();
}

export function filterChats(chats, filters = DEFAULT_FILTERS) {
  const view = filters?.view || 'all';
  return (chats || []).filter(chat => {
    if (view === 'system') return isSystemChat(chat);
    if (isSystemChat(chat)) return false;
    return view !== 'needs' || (Number(chat.open_items) || 0) > 0;
  });
}

export function chatCounts(chats) {
  const list = chats || [];
  return {
    needs: list.filter(chat => !isSystemChat(chat) && (Number(chat.open_items) || 0) > 0).length,
    all: list.filter(chat => !isSystemChat(chat)).length,
    system: list.filter(isSystemChat).length,
  };
}

/**
 * 760px 以下单列：先列表，选中后看详情（头部带返回）；桌面两栏同时显示（TD-5 2.1）。
 * 返回 'split' | 'list' | 'detail'。
 */
export function paneMode({ narrow, selectedId }) {
  if (!narrow) return 'split';
  return selectedId ? 'detail' : 'list';
}

/**
 * 选中哪个会话：保留仍在列表里的选择；桌面没有选择时选第一条，窄屏不自动进详情。
 * 选中的会话被筛选隐藏时仍保留（详情不跳走），只在会话已不存在时清除。
 */
export function resolveSelection({ chats, selectedId, narrow }) {
  const list = chats || [];
  if (selectedId && list.some(chat => chat.id === selectedId)) return selectedId;
  if (narrow) return 0;
  return list[0]?.id ?? 0;
}

/** 列表里替换一条（PATCH 返回的新会话视图），保持顺序。 */
export function replaceChat(chats, next) {
  return (chats || []).map(chat => (chat.id === next.id ? next : chat));
}

/**
 * 时间线：消息按 id 升序；每个结论作为一行插在它覆盖的、已加载的最后一条消息之后（TD-5 2.1）。
 * 只展示 active 结论；superseded 的旧结论不进时间线。
 */
export function buildTimeline(messages, decisions) {
  const byId = new Map((decisions || []).map(decision => [decision.id, decision]));
  const lastIndex = new Map();
  (messages || []).forEach((message, index) => {
    const decisionId = message.decision?.id;
    if (decisionId && message.decision.status !== 'superseded') lastIndex.set(decisionId, index);
  });
  const items = [];
  (messages || []).forEach((message, index) => {
    items.push({ kind: 'message', key: `m${message.id}`, message });
    const decisionId = message.decision?.id;
    if (decisionId && lastIndex.get(decisionId) === index) {
      const decision = byId.get(decisionId) || { ...message.decision, links: {} };
      items.push({ kind: 'decision', key: `d${decisionId}`, decision });
    }
  });
  return items;
}

export function senderLabel(message, people = []) {
  if (message?.is_self) return tx('s.messages.messagesModel.34');
  const person = people.find(item => item.person_key === message?.sender_key);
  return person?.display_name || message?.actor || message?.sender_key || tx('s.messages.messagesModel.39');
}

/**
 * 结论行上的操作（TD-5 2.3）：ignore 可一键追加闲聊规则；reply_draft / 其他待处理结论跳到待我处理；
 * 记忆跳到设置 · 记忆。返回 { kind, label } 列表，由组件绑定行为。
 */
export function decisionActions(decision) {
  const actions = [];
  if (!decision || decision.status === 'superseded') return actions;
  if (decision.conclusion === 'ignore' && splitReason(decision.reason).code === 'chitchat') actions.push({ kind: 'chitchat', label: tx('s.messages.messagesModel.40') });
  if (decision.conclusion === 'reply_draft') actions.push({ kind: 'open-inbox', label: tx('s.messages.messagesModel.41') });
  else if (decision.proposal_id || decision.links?.proposal) actions.push({ kind: 'open-inbox', label: tx('s.messages.messagesModel.42') });
  if (decision.conclusion !== 'reply_draft' && (decision.attention_item_id > 0 || decision.links?.attention_item)) {
    actions.push({ kind: 'open-inbox', label: decision.conclusion === 'todo' ? tx('s.messages.messagesModel.43') : tx('s.messages.messagesModel.44') });
  }
  if ((decision.memory_ids || []).length > 0) actions.push({ kind: 'open-memory', label: tx('s.messages.messagesModel.45', { memory_idsLength: decision.memory_ids.length }) });
  return dedupeActions(actions);
}

function dedupeActions(actions) {
  const seen = new Set();
  return actions.filter(action => {
    if (seen.has(action.kind)) return false;
    seen.add(action.kind);
    return true;
  });
}

/** 头部 Fact Strip（spec 5.6）：消息数 / 待处理 / 最近分拣 / 状态。 */
export function detailFacts(detail, formatTime = defaultTime) {
  const chat = detail?.chat || {};
  const loaded = detail?.messages?.length || 0;
  const lastRun = detail?.triage_runs?.[0];
  const state = stateView(chat.state);
  return [
    { key: 'messages', label: tx('s.messages.messagesModel.46'), value: detail?.has_more ? `${loaded}+` : String(loaded) },
    { key: 'pending', label: tx('s.messages.messagesModel.47'), value: String(Number(chat.pending_count) || 0), tone: Number(chat.pending_count) > 0 ? 'warning' : '' },
    { key: 'last-triage', label: tx('s.messages.messagesModel.48'), value: lastRun ? formatTime(lastRun.created_at) : '—', tone: lastRun?.status === 'failed' ? 'error' : '' },
    { key: 'state', label: tx('s.messages.messagesModel.49'), value: state.label, tone: state.tone === 'muted' ? '' : state.tone },
  ];
}

/** 改档位后的提示（TD-5 2.3）：从非 triage 改成 triage 只对之后的消息生效，提供"分拣最近 20 条"。 */
export function tierChangeNotice(response) {
  if (!response?.tier_applies_to_future_only) return null;
  return { text: tx('s.messages.messagesModel.50'), action: tx('s.messages.messagesModel.51', { RECENT_TRIAGE_COUNT }) };
}

export function triageProgress(detail, autoEnabled) {
  const { chat } = detail;
  const count = Number(chat.pending_count) || 0;
  const scheduled = Boolean(chat.manual_queued || autoEnabled);
  if (chat.state === 'triaging') return tx('s.messages.messagesModel.52');
  if (chat.state === 'failed') return tx(autoEnabled ? 's.messages.messagesModel.55' : 's.messages.messagesModel.53');
  if (count > 0) {
    if (scheduled && chat.state === 'waiting_model') return tx('s.messages.messagesModel.54');
    if (scheduled && chat.attempts > 0) return tx('s.messages.messagesModel.55');
    if (scheduled && chat.state === 'collecting') return tx('s.messages.messagesModel.56', { count });
    return tx('s.messages.messagesModel.57', { count });
  }
  const latest = detail.triage_runs?.[0];
  if (latest?.status === 'invalid') return tx('s.messages.messagesModel.58');
  if (latest?.status === 'applied' || latest?.status === 'skipped') return tx('s.messages.messagesModel.59');
  return tx('s.messages.messagesModel.60');
}

export function triageResultText(response) {
  if (response?.result === 'scheduled') {
    return response.reopened > 0 ? tx('s.messages.messagesModel.61', { reopened: response.reopened }) : tx('s.messages.messagesModel.62');
  }
  if (response?.result === 'nothing_pending') return tx('s.messages.messagesModel.60');
  return '';
}

/** SSE：只关心 inbox.chat_updated；返回需要刷新的会话 id（0 表示事件无关）。 */
export function chatUpdateFromEvent(event) {
  if (event?.type !== 'inbox.chat_updated') return 0;
  let payload = event.payload;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return 0; }
  }
  const id = Number(payload?.chat_id);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

// 按用户时区（设置 · 通用）显示，不用浏览器所在时区。
function defaultTime(value) {
  if (!value) return '—';
  const parts = zonedParts(value);
  if (!parts) return String(value);
  const pad = number => String(number).padStart(2, '0');
  return `${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function formatMessageTime(value, now = new Date()) {
  if (!value) return '';
  const parts = zonedParts(value);
  if (!parts) return String(value);
  const today = zonedParts(now);
  const pad = number => String(number).padStart(2, '0');
  const clock = `${pad(parts.hour)}:${pad(parts.minute)}`;
  const sameDay = parts.year === today.year && parts.month === today.month && parts.day === today.day;
  return sameDay ? clock : `${pad(parts.month)}-${pad(parts.day)} ${clock}`;
}

export { defaultTime as formatFactTime };
