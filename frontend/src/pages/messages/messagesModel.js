// TD-5 第 2 节 / TD-1 11.3：消息页的纯函数模型。组件只做渲染，取值、映射、筛选、时间线拼装都在这里。
import { zonedParts } from '../../utils/appTime.js';

export const NARROW_QUERY = '(max-width: 760px)';
export const RECENT_TRIAGE_COUNT = 20;

/**
 * 玄武对这个会话的态度（档位，TD-1 3.2；人话见 personal-agent-experience 10.3）。
 * '' 表示不在会话上设，按人 / 系统号 / 插件 / 系统默认解析。
 */
export const TIER_OPTIONS = [
  ['', '跟随默认'],
  ['triage', '帮你盯着'],
  ['context_only', '只当背景'],
  ['excluded', '不看'],
];
export const TIER_LABELS = { triage: '帮你盯着', context_only: '只当背景', excluded: '不看' };
export const TIER_HINTS = {
  triage: '要你做的、要你回的提出来；闲聊不管',
  context_only: '不提醒你，但判断别处的事时会参考',
  excluded: '不读、不记，像没接进来',
};
const TIER_FROM_LABELS = { chat: '你在这个会话上设的', person: '你对这个人设的', system_account: '系统号，默认不看', plugin: '来源默认', system: '默认' };

/** 会话状态 → status-dot（TD-5 2.2）。tone 对应 spec 5.5 的状态色。 */
const STATE_VIEWS = {
  idle: { label: '已就绪', tone: 'muted' },
  collecting: { label: '等待分拣', tone: 'muted' },
  triaging: { label: '分拣中', tone: 'running' },
  waiting_model: { label: '等待模型', tone: 'warning' },
  failed: { label: '分拣失败', tone: 'error' },
};

/** 结论类型 → pill（TD-5 2.2）。reminder 未在 TD-5 列出：与待办同为"等用户处理"，取 warning。 */
const CONCLUSION_VIEWS = {
  reply_draft: { label: 'REPLY DRAFT', text: '回复草稿', tone: 'warning' },
  todo: { label: 'TODO', text: '待办', tone: 'warning' },
  reminder: { label: 'REMINDER', text: '提醒', tone: 'warning' },
  triage_issue: { label: 'TRIAGE ISSUE', text: '待确认 issue', tone: 'info' },
  run_skill: { label: 'RUN SKILL', text: '按上次的做法', tone: 'info' },
  ignore: { label: 'IGNORE', text: '不用管', tone: 'muted' },
  remember: { label: 'REMEMBER', text: '记住', tone: 'muted' },
  needs_review: { label: 'NEEDS REVIEW', text: '需要你看', tone: 'error' },
  superseded: { label: 'SUPERSEDED', text: '已被重新判断', tone: 'muted' },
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
    return actor ? `${actor}参与的群聊 · ${chat.id}` : `未命名群聊 · ${chat.id}`;
  }
  return chat?.label || chat?.chat_key || `会话 ${chat?.id ?? ''}`.trim();
}

export function chatTypeLabel(chat) {
  if (chat?.chat_type === 'direct') return '单聊';
  if (chat?.chat_type === 'group') return '群';
  return '';
}

export function tierLabel(tier) {
  return TIER_LABELS[tier?.effective] || String(tier?.effective || '');
}

export function tierHint(tier) {
  if (!tier) return '';
  return tier.override ? TIER_FROM_LABELS.chat : (TIER_FROM_LABELS[tier.from] || '默认');
}

/** 列表元数据行右侧：只数真正要你处理的事（待办、工程活）；没有时只在不是"帮你盯着"的会话上标一下态度。 */
export function chatBadge(chat) {
  const open = Number(chat?.open_items) || 0;
  if (open > 0) return { text: `${open} 件`, tone: 'warning' };
  if (chat?.tier?.effective && chat.tier.effective !== 'triage') return { text: tierLabel(chat.tier), tone: 'muted' };
  return { text: '', tone: 'muted' };
}

/** 系统号会话（钉钉电话等）单独放在"系统通知"里。 */
export function isSystemChat(chat) {
  return chat?.tier?.from === 'system_account';
}

export function chatPreview(chat) {
  const last = chat?.last_message;
  if (!last) return '还没有消息';
  const who = last.is_self ? '我' : (last.actor || last.sender_key || '');
  const text = String(last.content || '').replace(/\s+/g, ' ').trim();
  return who ? `${who}：${text}` : text;
}

/** 列表上方三个页签：需要你（有待办 / 工程活）· 全部 · 系统通知。 */
export const CHAT_VIEWS = [['needs', '需要你'], ['all', '全部'], ['system', '系统通知']];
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
  if (message?.is_self) return '我';
  const person = people.find(item => item.person_key === message?.sender_key);
  return person?.display_name || message?.actor || message?.sender_key || '对方';
}

/**
 * 结论行上的操作（TD-5 2.3）：ignore 可一键追加闲聊规则；reply_draft / 其他待处理结论跳到待我处理；
 * 记忆跳到设置 · 记忆。返回 { kind, label } 列表，由组件绑定行为。
 */
export function decisionActions(decision) {
  const actions = [];
  if (!decision || decision.status === 'superseded') return actions;
  if (decision.conclusion === 'ignore' && splitReason(decision.reason).code === 'chitchat') actions.push({ kind: 'chitchat', label: '这是闲聊 → 以后这个人的闲聊都不用管' });
  if (decision.conclusion === 'reply_draft') actions.push({ kind: 'open-inbox', label: '去处理草稿' });
  else if (decision.proposal_id || decision.links?.proposal) actions.push({ kind: 'open-inbox', label: '查看提案' });
  if (decision.conclusion !== 'reply_draft' && (decision.attention_item_id > 0 || decision.links?.attention_item)) {
    actions.push({ kind: 'open-inbox', label: decision.conclusion === 'todo' ? '查看待办' : '去处理' });
  }
  if ((decision.memory_ids || []).length > 0) actions.push({ kind: 'open-memory', label: `查看记忆 · ${decision.memory_ids.length}` });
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
    { key: 'messages', label: '消息数', value: detail?.has_more ? `${loaded}+` : String(loaded) },
    { key: 'pending', label: '待分拣', value: String(Number(chat.pending_count) || 0), tone: Number(chat.pending_count) > 0 ? 'warning' : '' },
    { key: 'last-triage', label: '上次分拣', value: lastRun ? formatTime(lastRun.created_at) : '—', tone: lastRun?.status === 'failed' ? 'error' : '' },
    { key: 'state', label: '状态', value: state.label, tone: state.tone === 'muted' ? '' : state.tone },
  ];
}

/** 改档位后的提示（TD-5 2.3）：从非 triage 改成 triage 只对之后的消息生效，提供"分拣最近 20 条"。 */
export function tierChangeNotice(response) {
  if (!response?.tier_applies_to_future_only) return null;
  return { text: '只对之后的消息生效。', action: `分拣最近 ${RECENT_TRIAGE_COUNT} 条` };
}

export function triageProgress(detail, autoEnabled) {
  const { chat } = detail;
  const count = Number(chat.pending_count) || 0;
  const scheduled = Boolean(chat.manual_queued || autoEnabled);
  if (chat.state === 'triaging') return '分拣中…';
  if (chat.state === 'failed') return '分拣失败，可重新分拣';
  if (count > 0) {
    if (scheduled && chat.state === 'waiting_model') return '等待分拣模型可用';
    if (scheduled && chat.attempts > 0) return '上次分拣失败，已排队重试';
    if (scheduled && chat.state === 'collecting') return `已排队 · ${count} 条消息`;
    return `${count} 条消息待分拣`;
  }
  const latest = detail.triage_runs?.[0];
  if (latest?.status === 'invalid') return '分拣完成，有消息需要复核';
  if (latest?.status === 'applied' || latest?.status === 'skipped') return '分拣完成';
  return '没有待分拣的消息';
}

export function triageResultText(response) {
  if (response?.result === 'scheduled') {
    return response.reopened > 0 ? `已安排分拣，重新纳入 ${response.reopened} 条消息` : '已安排分拣';
  }
  if (response?.result === 'nothing_pending') return '没有待分拣的消息';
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
