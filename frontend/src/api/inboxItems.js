import { request } from './base.js';

// TD-5 第 3 节：待我处理里的 Inbox 事项（读走 /api/command-center/inbox 的 `inbox` 来源）。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });
const proposalPath = id => `/api/pi/action-proposals/${encodeURIComponent(id)}`;

export const inboxItemsApi = {
  respondRule: (id, accept) => post(`/api/pi/inbox/rules/${encodeURIComponent(id)}/respond`, { accept }),
  // ADR-XW-0102：和你自己的会话有关的事（接着做 / 另开 / 已做完 / 不是这个），以及你已经做了的事（关掉 / 留着）。
  respondOwnSessionLink: (id, choice) => post(`/api/pi/inbox/own-session-links/${encodeURIComponent(id)}/respond`, { choice }),
  // ADR-XW-0103：和以往的做法对不上时，照旧 / 按这次的判断 / 只回一句 / 问对方 / 不用管。
  respondPrecedentAsk: (id, choice) => post(`/api/pi/inbox/precedent-asks/${encodeURIComponent(id)}/respond`, { choice }),
  respondOwnSessionDone: (id, close) => post(`/api/pi/inbox/own-session-done/${encodeURIComponent(id)}/respond`, { close }),
  // ADR-XW-0104 §7：你在聊天里答应了要去做的事，记成待办 / 不用。
  respondTodoOffer: (id, accept) => post(`/api/pi/inbox/todo-offers/${encodeURIComponent(id)}/respond`, { accept }),
  // 回复草稿：发送 / 改了再发（content 为最终正文）；丢弃 = 驳回提案。
  sendReply: (proposalId, content) => post(`/api/pi/inbox/proposals/${encodeURIComponent(proposalId)}/send`, { content }),
  discard: proposalId => post(`${proposalPath(proposalId)}/reject`, { reason: 'user discarded inbox reply draft' }),
  // 提醒 / triage issue：批准一次；批准且以后同类自动（scope_kind：chat / person / source）留给放开提示与指令用。
  approve: (proposalId, { always = false, scopeKind = 'chat' } = {}) => post(
    `${proposalPath(proposalId)}/approve`,
    always ? { decision: 'approve_always', scope_kind: scopeKind } : {},
  ),
  // 驳回 / 已处理 / 改了再建都走 reject，靠 reason_code 区分：handled、edited 不算驳回；ignore、todo、other 写成分拣标注。
  reject: (proposalId, { reasonCode, note = '' }) => post(`${proposalPath(proposalId)}/reject`, { reason_code: reasonCode, note }),
  markHandled: proposalId => post(`${proposalPath(proposalId)}/reject`, { reason_code: 'handled' }),
  closeAsEdited: (proposalId, { projectId, workId }) => post(
    `${proposalPath(proposalId)}/reject`, { reason_code: 'edited', project_id: projectId, work_id: workId },
  ),
  completeTodo: id => post(`/api/pi/inbox/todos/${encodeURIComponent(id)}/complete`),
  dismissTodo: id => post(`/api/pi/inbox/todos/${encodeURIComponent(id)}/dismiss`),
  // 待办列表：开着的 + 最近 days 天关掉的；关掉的可以重新打开。
  listTodos: (days = 14) => request(`/api/pi/inbox/todos?days=${encodeURIComponent(days)}`),
  reopenTodo: id => post(`/api/pi/inbox/todos/${encodeURIComponent(id)}/reopen`),
  // 放开提示：以后自动 / 不用了。
  // 顶部汇报与"我替你处理了"（只读）。
  digest: () => request('/api/pi/inbox/digest'),
  // 你的回复说明办完了、Pi 关掉的那几件：撤销。
  undoClosed: undoId => post('/api/pi/inbox/closed/undo', { undo_id: undoId }),
  respondSuggestion: (ruleId, accept) => post(`/api/pi/autonomy/rules/${encodeURIComponent(ruleId)}/suggestion`, { accept }),
};
