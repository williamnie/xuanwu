// 聊天页待批卡的纯数据转换：只展示本会话仍有效的待批动作。

const KIND_LABELS = {
  'host.shell_exec': 'HOST SHELL · 等你批准',
  'mcp.tool.call': 'MCP · 等你批准',
};

function parsePayload(text) {
  try {
    const value = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @returns {null | { id: string, kind: string, title: string, command: string, cwd: string, program: string }} */
export function pendingActionView(action, now = Date.now()) {
  if (!action || action.status !== 'pending' || !action.id) return null;
  const payload = parsePayload(action.payload_json);
  const lease = Date.parse(text(payload.lease_expires_at) || text(action.lease_expires_at));
  if (Number.isFinite(lease) && lease <= now) return null;
  const rationale = text(action.rationale).split('\n')[0];
  return {
    id: String(action.id),
    kind: KIND_LABELS[action.action_type] || `${String(action.action_type || 'ACTION').toUpperCase()} · 等你批准`,
    title: text(payload.reason) || rationale || '玄武请求执行一个动作',
    command: text(payload.command),
    cwd: text(payload.cwd),
    program: action.action_type === 'host.shell_exec' ? text(payload.always_allow_program) : '',
  };
}

export function pendingActionViews(actions, now = Date.now()) {
  return (Array.isArray(actions) ? actions : []).map(action => pendingActionView(action, now)).filter(Boolean);
}

export function isPendingActionEvent(event) {
  const type = String(event?.type || '');
  return type.startsWith('pi.action_') || type === 'approval.resolved';
}
