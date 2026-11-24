// 待办列表（/api/pi/inbox/todos）：开着的和最近关掉的，每条一行。
const CLOSED_BY = { you: '你点的', reply: '你回复后自动关掉', tell: '你说办完了' };

function shortDate(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todoRow(todo, now = new Date()) {
  const chat = todo.chat?.label || '';
  if (todo.status === 'open') {
    return {
      key: `todo-${todo.id}`, id: todo.id, title: todo.title, open: true, tone: 'warning',
      meta: [chat, shortDate(todo.created_at, now)].filter(Boolean).join(' · '), note: '',
    };
  }
  const state = todo.status === 'dismissed' ? '已忽略' : '已办';
  return {
    key: `todo-${todo.id}`, id: todo.id, title: todo.title, open: false, tone: 'idle',
    meta: [state, CLOSED_BY[todo.closed_by] || '', chat, shortDate(todo.closed_at || todo.created_at, now)].filter(Boolean).join(' · '),
    note: todo.closed_by === 'reply' || todo.closed_by === 'tell' ? todo.closed_why || '' : '',
  };
}

export function todoRows(list, now = new Date()) {
  return {
    open: (list?.open || []).map(todo => todoRow(todo, now)),
    closed: (list?.closed || []).map(todo => todoRow(todo, now)),
    days: list?.closed_days || 14,
  };
}
