import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';
// TD-5 第 3 节：待我处理里的 Inbox 事项（回复草稿、提醒、triage issue、放开提示）。
// 纯函数：卡片文案、状态点、操作列表与提交结果判定；组件只做渲染。

/**
 * 驳回要说原因：原因会写成分拣标注（以后评测 / 微调用），并让 Pi 少提这一类。
 * 「已处理」「编辑后创建」不是驳回，不在这里。
 */
export const REJECT_REASONS = [
  { code: 'ignore', label: tx('s.command-center.inboxItemsModel.1') },
  { code: 'todo', label: tx('s.command-center.inboxItemsModel.2') },
  { code: 'other', label: tx('s.command-center.inboxItemsModel.3') },
];
export const REJECT_NOTE_MAX_LENGTH = 200;

/** 驳回原因校验：必须选一项；选「其他」时要写一句。返回错误文案或空串。 */
export function rejectReasonError(code, note) {
  if (!REJECT_REASONS.some(reason => reason.code === code)) return tx('s.command-center.inboxItemsModel.4');
  const text = String(note ?? '').trim();
  if (code === 'other' && text === '') return tx('s.command-center.inboxItemsModel.5');
  if (text.length > REJECT_NOTE_MAX_LENGTH) return tx('s.command-center.inboxItemsModel.6', { REJECT_NOTE_MAX_LENGTH });
  return '';
}

const KIND_VIEWS = {
  rule_suggestion: { label: 'RULE', tone: 'warning' },
  reply_draft: { label: 'REPLY DRAFT', tone: 'warning' },
  reminder: { label: 'REMINDER', tone: 'warning' },
  triage_issue: { label: 'TRIAGE ISSUE', tone: 'warning' },
  autonomy_suggestion: { label: 'AUTONOMY', tone: 'idle' },
  skill_run: { label: 'USUAL WAY', tone: 'warning' },
  own_session_link: { label: 'YOUR SESSION', tone: 'warning' },
  own_session_done: { label: 'ALREADY DONE', tone: 'warning' },
  precedent_ask: { label: 'SAME AS USUAL', tone: 'warning' },
  todo_offer: { label: 'SAVE AS TO-DO', tone: 'warning' },
};

/** 每种卡片的操作。全部为 secondary（spec 5.8.1 的 2026-10-15 补充）；锁定为问的动作不给"以后同类自动"。 */
export function inboxCardActions(inbox, { editing = false } = {}) {
  switch (inbox?.kind) {
    case 'reply_draft':
      return [
        { id: 'send', label: tx('s.command-center.inboxItemsModel.7'), confirm: true },
        { id: 'edit', label: editing ? tx('s.command-center.inboxItemsModel.8') : tx('s.command-center.inboxItemsModel.9') },
        { id: 'discard', label: tx('s.command-center.inboxItemsModel.10') },
      ];
    // 提醒 / triage issue：批准、已处理（你自己办了，不算驳回）、驳回（要选原因）。
    // "以后同类自动"不放在卡上：连续批准后会单独出一张放开提示。
    case 'reminder':
      return [{ id: 'approve', label: tx('s.command-center.inboxItemsModel.15') }, { id: 'handled', label: tx('s.command-center.inboxItemsModel.16') }, { id: 'reject', label: tx('s.command-center.inboxItemsModel.17'), danger: true }];
    case 'triage_issue':
      return issueProjectReady(inbox)
        ? [
          { id: 'approve', label: tx('s.command-center.inboxItemsModel.15') }, { id: 'edit_issue', label: tx('s.command-center.inboxItemsModel.18') },
          { id: 'handled', label: tx('s.command-center.inboxItemsModel.16') }, { id: 'reject', label: tx('s.command-center.inboxItemsModel.17'), danger: true },
        ]
        : [{ id: 'edit_issue', label: tx('s.command-center.inboxItemsModel.19') }, { id: 'handled', label: tx('s.command-center.inboxItemsModel.16') }, { id: 'reject', label: tx('s.command-center.inboxItemsModel.17'), danger: true }];
    // ADR-XW-0101：按上次的做法办（技能只是做法，不单独突出，ADR-XW-0102 §5）。办完出回复草稿。
    case 'skill_run':
      return [{ id: 'approve', label: tx('s.command-center.inboxItemsModel.20') }, { id: 'handled', label: tx('s.command-center.inboxItemsModel.16') }, { id: 'reject', label: tx('s.command-center.inboxItemsModel.17'), danger: true }];
    // ADR-XW-0102：选项由后端按分拣判断给出（已做完只在它认为做完了时出现）。
    // 改到别的会话的候选（continue:<会话>）不铺成按钮，收进「换个会话」里单选。
    // 按钮多，卡片上整行排在正文下面（InboxItemCard.css），不挤正文。
    case 'own_session_link': {
      const fixed = (inbox.choices || []).filter(choice => !isSwitchSessionChoice(choice.id));
      const actions = fixed.map(choice => ({ id: choice.id, label: choice.label }));
      return switchSessionChoices(inbox).length ? [...actions, { id: 'switch_session', label: tx('s.command-center.inboxItemsModel.21') }] : actions;
    }
    // ADR-XW-0103 §7.3：选项由后端给出，第一个是以往的做法。
    case 'precedent_ask':
      return (inbox.choices || []).map(choice => ({ id: choice.id, label: choice.label }));
    case 'own_session_done':
      return [{ id: 'close', label: tx('s.command-center.inboxItemsModel.22') }, { id: 'keep', label: tx('s.command-center.inboxItemsModel.23') }];
    // ADR-XW-0104 §7：点了才真的建待办。
    case 'todo_offer':
      return [{ id: 'save_todo', label: tx('s.command-center.inboxItemsModel.todoSave') }, { id: 'skip', label: tx('s.command-center.inboxItemsModel.todoSkip') }];
    case 'rule_suggestion':
      return [{ id: 'accept', label: tx('s.command-center.inboxItemsModel.24') }, { id: 'decline', label: tx('s.command-center.inboxItemsModel.25') }];
    case 'autonomy_suggestion':
      return [{ id: 'accept', label: tx('s.command-center.inboxItemsModel.26') }, { id: 'decline', label: tx('s.command-center.inboxItemsModel.27') }];
    default:
      return [];
  }
}

const SWITCH_SESSION_PREFIX = 'continue:';
export const isSwitchSessionChoice = id => String(id).startsWith(SWITCH_SESSION_PREFIX);
/** 会话关联卡：玄武挑错会话时可改选的最近会话。 */
export function switchSessionChoices(inbox) {
  return inbox?.kind === 'own_session_link' ? (inbox.choices || []).filter(choice => isSwitchSessionChoice(choice.id)) : [];
}

/** 项目已定且不需要确认时，才能直接批准；否则先选项目。 */
export function issueProjectReady(inbox) {
  return Boolean(inbox?.project_id) && inbox?.project_confirmation_required !== true;
}

/**
 * 从 triage issue 卡片"编辑 / 选项目并创建"打开新建任务：预填标题、正文、项目，默认勾上"创建后入队"（直接开始）。
 * `source` 让保存后关掉原提案（记为改了再建，不算驳回）。
 */
export function inboxIssueDraft(inbox) {
  const origin = [inbox.chat?.source, inbox.chat?.label].filter(Boolean).join(' · ');
  const body = [...new Set([inbox.body, inbox.summary !== inbox.title ? inbox.summary : ''].filter(Boolean))];
  return {
    id: `proposal-${inbox.proposal_id}`,
    title: inbox.title || inbox.summary || '',
    goal: [...body, origin ? tx('s.command-center.inboxItemsModel.28', { origin }) : ''].filter(Boolean).join('\n\n') || inbox.title || '',
    project_id: inbox.project_id || '',
    status: 'todo',
  };
}

/** 新建任务弹窗的预填：triage issue 走 inboxIssueDraft，待办走 inboxTodoDraft。 */
export function inboxCreateDraft(inbox) {
  return inbox?.kind === 'triage_issue' ? inboxIssueDraft(inbox) : inboxTodoDraft(inbox);
}

export function inboxTodoDraft(inbox) {
  const contents = [...new Set([inbox.title, inbox.summary, inbox.quote].filter(Boolean))];
  const source = [tx('s.command-center.inboxItemsModel.29', { attention_item_id: inbox.attention_item_id }), inbox.chat?.source, inbox.chat?.label].filter(Boolean).join(' · ');
  if (inbox.due_at) contents.push(tx('s.command-center.inboxItemsModel.30', { formatDue: formatDue(inbox.due_at) }));
  return { id: `todo-${inbox.attention_item_id}`, title: inbox.title || inbox.summary || '', goal: [...contents, tx('s.command-center.inboxItemsModel.31', { source })].join('\n\n') };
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
  if (inbox?.kind === 'reply_draft') return inbox.purpose ? tx('s.command-center.inboxItemsModel.32', { purpose: inbox.purpose }) : tx('s.command-center.inboxItemsModel.33');
  return inbox?.title || inbox?.summary || '';
}

function inboxDetail(inbox) {
  const due = inbox?.due_at ? tx('s.command-center.inboxItemsModel.34', { formatDue: formatDue(inbox.due_at) }) : '';
  switch (inbox?.kind) {
    case 'reminder':
      return [due, inbox.reason].filter(Boolean).join(' · ');
    case 'triage_issue':
      return [
        inbox.project_id ? tx('s.command-center.inboxItemsModel.36', { project_id: inbox.project_id }) : tx('s.command-center.inboxItemsModel.37'),
        inbox.project_confirmation_required ? tx('s.command-center.inboxItemsModel.38') : '',
        tx('s.command-center.inboxItemsModel.39'),
      ].filter(Boolean).join(' · ');
    case 'rule_suggestion':
    case 'autonomy_suggestion':
      return inbox.summary || '';
    case 'skill_run':
      return [tx('s.command-center.inboxItemsModel.40'), inbox.body || inbox.reason || ''].filter(Boolean).join(' · ');
    case 'precedent_ask':
    case 'own_session_link':
    case 'own_session_done':
    case 'todo_offer':
      return String(inbox.summary || '').replace(/\s*\n\s*/g, ' ');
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
  if (value === '') return tx('s.command-center.inboxItemsModel.41');
  if (value.length > REPLY_MAX_LENGTH) return tx('s.command-center.inboxItemsModel.42', { REPLY_MAX_LENGTH });
  return '';
}

/** 提案批准 / 发送的结果：执行失败时返回错误文案（提案已批准，但动作没执行成功）。 */
export function proposalExecutionError(result) {
  const failed = (result?.executions || []).find(execution => execution?.execution_status === 'failed');
  return failed ? failed.error || tx('s.command-center.inboxItemsModel.43') : '';
}

export function inboxActionSuccess(kind, action, result = null) {
  if (kind === 'rule_suggestion') return action === 'accept' ? tx('s.command-center.inboxItemsModel.44') : tx('s.command-center.inboxItemsModel.45');
  if (kind === 'own_session_link') {
    if (result?.fallback_reason) return tx('s.command-center.inboxItemsModel.46', { fallback_reason: result.fallback_reason });
    if (isSwitchSessionChoice(action)) return tx('s.command-center.inboxItemsModel.47');
    return ({ continue: tx('s.command-center.inboxItemsModel.48'), new_issue: tx('s.command-center.inboxItemsModel.49'), done: tx('s.command-center.inboxItemsModel.50'), later: tx('s.command-center.inboxItemsModel.51'), not_related: tx('s.command-center.inboxItemsModel.52') })[action] || tx('s.command-center.inboxItemsModel.16');
  }
  if (kind === 'precedent_ask') {
    if (result?.needs_project) return tx('s.command-center.inboxItemsModel.precedentProject');
    if (action === 'skip') return tx('s.command-center.inboxItemsModel.precedentSkip');
    return tx(action === 'reply' || action === 'ask' ? 's.command-center.inboxItemsModel.precedentDraft' : 's.command-center.inboxItemsModel.precedentStarted');
  }
  if (kind === 'todo_offer') return tx(action === 'save_todo' ? 's.command-center.inboxItemsModel.todoSaved' : 's.command-center.inboxItemsModel.todoSkipped');
  if (kind === 'own_session_done') return action === 'close' ? tx('s.command-center.inboxItemsModel.53') : tx('s.command-center.inboxItemsModel.54');
  return ({
    send: tx('s.command-center.inboxItemsModel.55'),
    discard: tx('s.command-center.inboxItemsModel.56'),
    approve: kind === 'reminder' ? tx('s.command-center.inboxItemsModel.59') : kind === 'skill_run' ? tx('s.command-center.inboxItemsModel.60') : tx('s.command-center.inboxItemsModel.61'),
    handled: tx('s.command-center.inboxItemsModel.62'),
    reject: tx('s.command-center.inboxItemsModel.63'),
    accept: tx('s.command-center.inboxItemsModel.64'),
    decline: tx('s.command-center.inboxItemsModel.65'),
  })[action] || tx('s.command-center.inboxItemsModel.16');
}
