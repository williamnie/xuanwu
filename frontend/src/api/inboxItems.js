import { request } from './base.js';

// TD-5 第 3 节：待我处理里的 Inbox 事项（读走 /api/command-center/inbox 的 `inbox` 来源）。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });
const proposalPath = id => `/api/pi/action-proposals/${encodeURIComponent(id)}`;

export const inboxItemsApi = {
  // 回复草稿：发送 / 改了再发（content 为最终正文）；丢弃 = 驳回提案。
  sendReply: (proposalId, content) => post(`/api/pi/inbox/proposals/${encodeURIComponent(proposalId)}/send`, { content }),
  discard: proposalId => post(`${proposalPath(proposalId)}/reject`, { reason: 'user discarded inbox reply draft' }),
  // 提醒 / triage issue：批准一次、批准且以后同类自动（scope_kind：chat / person / source）、驳回。
  approve: (proposalId, { always = false, scopeKind = 'chat' } = {}) => post(
    `${proposalPath(proposalId)}/approve`,
    always ? { decision: 'approve_always', scope_kind: scopeKind } : {},
  ),
  reject: proposalId => post(`${proposalPath(proposalId)}/reject`, { reason: 'user rejected inbox proposal' }),
  completeTodo: id => post(`/api/pi/inbox/todos/${encodeURIComponent(id)}/complete`),
  dismissTodo: id => post(`/api/pi/inbox/todos/${encodeURIComponent(id)}/dismiss`),
  // 放开提示：以后自动 / 不用了。
  // 顶部汇报与"我替你处理了"（只读）。
  digest: () => request('/api/pi/inbox/digest'),
  // 你的回复说明办完了、Pi 关掉的那几件：撤销。
  undoClosed: undoId => post('/api/pi/inbox/closed/undo', { undo_id: undoId }),
  respondSuggestion: (ruleId, accept) => post(`/api/pi/autonomy/rules/${encodeURIComponent(ruleId)}/suggestion`, { accept }),
};
