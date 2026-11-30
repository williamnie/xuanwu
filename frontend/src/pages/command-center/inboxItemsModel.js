import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
// TD-5 第 3 节：待我处理里的 Inbox 事项（回复草稿、待办、提醒、triage issue、放开提示）。
// 纯函数：卡片文案、状态点、操作列表与提交结果判定；组件只做渲染。

/**
 * 驳回要说原因：原因会写成分拣标注（以后评测 / 微调用），并让 Pi 少提这一类。
 * 「已处理」「编辑后创建」不是驳回，不在这里。
 */
export const REJECT_REASONS = [
  { code: 'ignore', label: '这类消息不用管' },
  { code: 'todo', label: '记成待办就行，不用建任务' },
  { code: 'other', label: '其他原因' },
];
export const REJECT_NOTE_MAX_LENGTH = 200;

/** 驳回原因校验：必须选一项；选「其他」时要写一句。返回错误文案或空串。 */
export function rejectReasonError(code, note) {
  if (!REJECT_REASONS.some(reason => reason.code === code)) return '请选一个驳回原因';
  const text = String(note ?? '').trim();
  if (code === 'other' && text === '') return '选「其他原因」时请写一句';
  if (text.length > REJECT_NOTE_MAX_LENGTH) return `原因不能超过 ${REJECT_NOTE_MAX_LENGTH} 字`;
  return '';
}

const KIND_VIEWS = {
  rule_suggestion: { label: 'RULE', tone: 'warning' },
  reply_draft: { label: 'REPLY DRAFT', tone: 'warning' },
  todo: { label: 'TODO', tone: 'warning' },
  reminder: { label: 'REMINDER', tone: 'warning' },
  triage_issue: { label: 'TRIAGE ISSUE', tone: 'warning' },
  autonomy_suggestion: { label: 'AUTONOMY', tone: 'idle' },
  skill_run: { label: 'USUAL WAY', tone: 'warning' },
  own_session_link: { label: 'YOUR SESSION', tone: 'warning' },
  own_session_done: { label: 'ALREADY DONE', tone: 'warning' },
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
    // 提醒 / triage issue：批准、已处理（你自己办了，不算驳回）、驳回（要选原因）。
    // "以后同类自动"不放在卡上：连续批准后会单独出一张放开提示。
    case 'reminder':
      return [{ id: 'approve', label: '批准' }, { id: 'handled', label: '已处理' }, { id: 'reject', label: '驳回', danger: true }];
    case 'triage_issue':
      return issueProjectReady(inbox)
        ? [
          { id: 'approve', label: '批准' }, { id: 'edit_issue', label: '编辑' },
          { id: 'handled', label: '已处理' }, { id: 'reject', label: '驳回', danger: true },
        ]
        : [{ id: 'edit_issue', label: '选项目并创建' }, { id: 'handled', label: '已处理' }, { id: 'reject', label: '驳回', danger: true }];
    // ADR-XW-0101：按上次的做法办（技能只是做法，不单独突出，ADR-XW-0102 §5）。办完出回复草稿。
    case 'skill_run':
      return [{ id: 'approve', label: '照做' }, { id: 'handled', label: '已处理' }, { id: 'reject', label: '驳回', danger: true }];
    // ADR-XW-0102：选项由后端按分拣判断给出（已做完只在它认为做完了时出现）。
    // 改到别的会话的候选（continue:<会话>）不铺成按钮，收进「换个会话」里单选。
    // 按钮多，卡片上整行排在正文下面（InboxItemCard.css），不挤正文。
    case 'own_session_link': {
      const fixed = (inbox.choices || []).filter(choice => !isSwitchSessionChoice(choice.id));
      const actions = fixed.map(choice => ({ id: choice.id, label: choice.label }));
      return switchSessionChoices(inbox).length ? [...actions, { id: 'switch_session', label: '换个会话' }] : actions;
    }
    case 'own_session_done':
      return [{ id: 'close', label: '关掉' }, { id: 'keep', label: '留着' }];
    case 'rule_suggestion':
      return [{ id: 'accept', label: '记下这条规矩' }, { id: 'decline', label: '不对' }];
    case 'autonomy_suggestion':
      return [{ id: 'accept', label: '以后自动' }, { id: 'decline', label: '不用了' }];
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
    goal: [...body, origin ? `来源：${origin}` : ''].filter(Boolean).join('\n\n') || inbox.title || '',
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
    case 'rule_suggestion':
    case 'autonomy_suggestion':
      return inbox.summary || '';
    case 'skill_run':
      return ['按上次的做法', inbox.body || inbox.reason || ''].filter(Boolean).join(' · ');
    case 'own_session_link':
    case 'own_session_done':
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
  if (value === '') return '回复内容不能为空';
  if (value.length > REPLY_MAX_LENGTH) return `回复不能超过 ${REPLY_MAX_LENGTH} 字`;
  return '';
}

/** 提案批准 / 发送的结果：执行失败时返回错误文案（提案已批准，但动作没执行成功）。 */
export function proposalExecutionError(result) {
  const failed = (result?.executions || []).find(execution => execution?.execution_status === 'failed');
  return failed ? failed.error || '动作执行失败' : '';
}

export function inboxActionSuccess(kind, action, result = null) {
  if (kind === 'rule_suggestion') return action === 'accept' ? '已记下这条规矩' : '七天内不再提这条规矩';
  if (kind === 'own_session_link') {
    if (result?.fallback_reason) return `发不进那个会话（${result.fallback_reason}），已改为另开`;
    if (isSwitchSessionChoice(action)) return '已发进你选的会话，也记下这次关联错了';
    return ({ continue: '已发进你的会话', new_issue: '已另开', done: '好的，记为你已经做完了', later: '已记成待办，想做时在下面待办里找它', not_related: '好的，已另开，也记下这次判断错了' })[action] || '已处理';
  }
  if (kind === 'own_session_done') return action === 'close' ? '已关掉' : '好的，留着，这个会话不会再为它问你';
  return ({
    send: '已交给来源插件发送',
    discard: '已丢弃草稿',
    complete: '已完成',
    dismiss: '已忽略',
    approve: kind === 'reminder' ? '已建提醒' : kind === 'skill_run' ? '已照上次的做法办完，回复草稿在待我处理里' : '已建 triage issue',
    handled: '好的，记为你已处理',
    reject: '已驳回，原因已记下',
    accept: '以后同类自动执行',
    decline: '好的，继续问你',
  })[action] || '已处理';
}
