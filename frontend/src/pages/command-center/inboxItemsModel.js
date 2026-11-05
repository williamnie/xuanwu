import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
// TD-5 第 3 节：待我处理里的 Inbox 事项（回复草稿、待办、提醒、triage issue、放开提示）。
// 纯函数：卡片文案、状态点、操作列表与提交结果判定；组件只做渲染。

/** "批准，以后同类自动"的范围（TD-3 第 6 节，默认会话级）。 */
export const AUTONOMY_SCOPE_OPTIONS = [
  ['chat', '本会话'],
  ['person', '这个人'],
  ['source', '整个来源'],
];

const KIND_VIEWS = {
  reply_draft: { label: 'REPLY DRAFT', tone: 'warning' },
  todo: { label: 'TODO', tone: 'warning' },
  reminder: { label: 'REMINDER', tone: 'warning' },
  triage_issue: { label: 'TRIAGE ISSUE', tone: 'warning' },
  autonomy_suggestion: { label: 'AUTONOMY', tone: 'idle' },
};

/** 每种卡片的操作。全部为 secondary（spec 5.8.1 的 2026-10-15 补充）；锁定为问的动作不给"以后同类自动"。 */
export function inboxCardActions(inbox, { editing = false } = {}) {
  switch (inbox?.kind) {
    case 'reply_draft':
      return [
        { id: 'send', label: '发送', confirm: true },
        { id: 'edit', label: editing ? '取消修改' : '改了再发' },
        { id: 'discard', label: '丢弃' },
      ];
    case 'todo':
      return [
        { id: 'create_issue', label: '创建 Issue' }, { id: 'create_cron', label: '创建定时任务' },
        { id: 'complete', label: '完成' }, { id: 'dismiss', label: '忽略' },
      ];
    case 'reminder':
    case 'triage_issue':
      return [
        { id: 'approve', label: '批准' },
        ...(inbox.releasable === true ? [{ id: 'approve_always', label: '批准，以后同类自动' }] : []),
        { id: 'reject', label: '驳回' },
      ];
    case 'autonomy_suggestion':
      return [{ id: 'accept', label: '以后自动' }, { id: 'decline', label: '不用了' }];
    default:
      return [];
  }
}

export function inboxTodoDraft(inbox) {
  const contents = [...new Set([inbox.title, inbox.summary, inbox.quote].filter(Boolean))];
  const source = [`待办 #${inbox.attention_item_id}`, inbox.chat?.source, inbox.chat?.label].filter(Boolean).join(' · ');
  if (inbox.due_at) contents.push(`原待办到期：${formatDue(inbox.due_at)}`);
  return { id: `todo-${inbox.attention_item_id}`, title: inbox.title || inbox.summary || '', goal: [...contents, `来源：${source}`].join('\n\n') };
}

export function inboxCardView(inbox) {
  const view = KIND_VIEWS[inbox?.kind] || { label: 'INBOX', tone: 'warning' };
  const chat = inbox?.chat ? `${inbox.chat.source} · ${inbox.chat.label}` : '';
  return {
    label: chat ? `${view.label} · ${chat}` : view.label,
    tone: view.tone,
    title: inboxTitle(inbox),
    detail: inboxDetail(inbox),
  };
}

function inboxTitle(inbox) {
  if (inbox?.kind === 'reply_draft') return inbox.purpose ? `回复：${inbox.purpose}` : '回复草稿';
  return inbox?.title || inbox?.summary || '';
}

function inboxDetail(inbox) {
  const due = inbox?.due_at ? `到期 ${formatDue(inbox.due_at)}` : '';
  switch (inbox?.kind) {
    case 'todo':
      return due || '没有到期时间';
    case 'reminder':
      return [due, inbox.reason].filter(Boolean).join(' · ');
    case 'triage_issue':
      return [
        inbox.project_id ? `项目 ${inbox.project_id}` : '项目待定',
        inbox.project_confirmation_required ? '需确认项目' : '',
        '建为 triage，不入队',
      ].filter(Boolean).join(' · ');
    case 'autonomy_suggestion':
      return inbox.summary || '';
    default:
      return inbox?.reason || '';
  }
}

function formatDue(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}

/** 发送前的草稿校验：非空、≤ 2000 字（与后端一致）。返回错误文案或空串。 */
export const REPLY_MAX_LENGTH = 2000;
export function replyDraftError(text) {
  const value = String(text ?? '').trim();
  if (value === '') return '回复内容不能为空';
  if (value.length > REPLY_MAX_LENGTH) return `回复不能超过 ${REPLY_MAX_LENGTH} 字`;
  return '';
}

/** 提案批准 / 发送的结果：执行失败时返回错误文案（提案已批准，但动作没执行成功）。 */
export function proposalExecutionError(result) {
  const failed = (result?.executions || []).find(execution => execution?.execution_status === 'failed');
  return failed ? failed.error || '动作执行失败' : '';
}

export function inboxActionSuccess(kind, action) {
  return ({
    send: '已交给来源插件发送',
    discard: '已丢弃草稿',
    complete: '已完成',
    dismiss: '已忽略',
    approve: kind === 'reminder' ? '已建提醒' : '已建 triage issue',
    approve_always: '已批准，以后同类自动',
    reject: '已驳回',
    accept: '以后同类自动执行',
    decline: '好的，继续问你',
  })[action] || '已处理';
}
