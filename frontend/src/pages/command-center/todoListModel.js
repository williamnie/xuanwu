import { zonedParts } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';
// 待办列表（/api/pi/inbox/todos）：开着的和最近关掉的，每条一行。
const CLOSED_BY = { you: tx('s.command-center.todoListModel.1'), reply: tx('s.command-center.todoListModel.2'), tell: tx('s.command-center.todoListModel.3') };

const pad = value => String(value).padStart(2, '0');
const dayNumber = parts => parts.year * 10000 + parts.month * 100 + parts.day;

function shortDate(iso, now) {
  const parts = zonedParts(iso);
  if (!parts) return '';
  return dayNumber(parts) === dayNumber(zonedParts(now)) ? `${pad(parts.hour)}:${pad(parts.minute)}` : `${pad(parts.month)}-${pad(parts.day)}`;
}

/** 到期：只写了日期的按用户时区的那一天算，过了当天才算过期；带时间的过了时刻就算。 */
export function todoDue(value, now = new Date()) {
  const text = String(value || '').trim();
  if (!text) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const parts = dateOnly ? { year: Number(dateOnly[1]), month: Number(dateOnly[2]), day: Number(dateOnly[3]), hour: 23, minute: 59 } : zonedParts(text);
  if (!parts) return { state: 'later', text: tx('s.command-center.inboxItemsModel.34', { formatDue: text }), order: 0 };
  const day = dayNumber(parts);
  const today = dayNumber(zonedParts(now));
  const clock = dateOnly ? '' : `${pad(parts.hour)}:${pad(parts.minute)}`;
  const date = `${pad(parts.month)}-${pad(parts.day)}`;
  const order = day * 10000 + parts.hour * 100 + parts.minute;
  if (day < today || (!dateOnly && new Date(text) < now)) {
    return { state: 'overdue', text: tx('s.command-center.todoListModel.6', { due: day === today ? clock : date }), order };
  }
  if (day === today) return { state: 'today', text: tx('s.command-center.todoListModel.7', { clock }).trim(), order };
  return { state: 'later', text: tx('s.command-center.inboxItemsModel.34', { formatDue: [date, clock].filter(Boolean).join(' ') }), order };
}

/** 过期和今天到期的排最前（早到期的在前），其余保持新建的在前。 */
function byUrgency(left, right) {
  const urgent = row => Boolean(row.due) && row.due.state !== 'later';
  if (urgent(left) !== urgent(right)) return urgent(left) ? -1 : 1;
  return urgent(left) ? left.due.order - right.due.order : 0;
}

export function todoRow(todo, now = new Date()) {
  const chat = todo.chat?.label || '';
  if (todo.status === 'open') {
    return {
      key: `todo-${todo.id}`, id: todo.id, title: todo.title, open: true, tone: 'warning',
      meta: [chat, shortDate(todo.created_at, now)].filter(Boolean).join(' · '), note: '',
      due: todoDue(todo.due_at, now),
      // 「更多」里创建 Issue / 定时任务用的来源，字段同 inboxTodoDraft / closeInboxSourceAfterCreate。
      source: { kind: 'todo', attention_item_id: todo.id, title: todo.title, summary: todo.summary, due_at: todo.due_at, chat: todo.chat },
    };
  }
  const state = todo.status === 'dismissed' ? tx('s.command-center.todoListModel.4') : tx('s.command-center.todoListModel.5');
  return {
    key: `todo-${todo.id}`, id: todo.id, title: todo.title, open: false, tone: 'idle',
    meta: [state, CLOSED_BY[todo.closed_by] || '', chat, shortDate(todo.closed_at || todo.created_at, now)].filter(Boolean).join(' · '),
    note: todo.closed_by === 'reply' || todo.closed_by === 'tell' ? todo.closed_why || '' : '',
  };
}

export function todoRows(list, now = new Date()) {
  return {
    open: (list?.open || []).map(todo => todoRow(todo, now)).sort(byUrgency),
    closed: (list?.closed || []).map(todo => todoRow(todo, now)),
    days: list?.closed_days || 14,
  };
}
