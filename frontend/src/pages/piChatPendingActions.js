import { tx } from '../i18n/tx.js';
// 聊天页待批卡的纯数据转换：只展示本会话仍有效的待批动作。

const KIND_LABELS = {
  'host.shell_exec': tx('s.piChatPendingActions.1'),
  'mcp.tool.call': tx('s.piChatPendingActions.2'),
  'mcp.server.install': tx('s.piChatPendingActions.3'),
};

/** 这些动作的审批卡带「以后都允许 …」：host_shell 按程序，MCP 按工具（所有对话生效）。 */
const ALWAYS_ALLOW_TYPES = new Set(['host.shell_exec', 'mcp.tool.call']);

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
    kind: KIND_LABELS[action.action_type] || tx('s.piChatPendingActions.4', { value: String(action.action_type || 'ACTION').toUpperCase() }),
    title: text(payload.reason) || rationale || tx('s.piChatPendingActions.5'),
    command: text(payload.command) || text(payload.command_preview),
    cwd: text(payload.cwd),
    program: ALWAYS_ALLOW_TYPES.has(action.action_type) ? text(payload.always_allow_program) : '',
  };
}

export function pendingActionViews(actions, now = Date.now()) {
  return (Array.isArray(actions) ? actions : []).map(action => pendingActionView(action, now)).filter(Boolean);
}

export function isPendingActionEvent(event) {
  const type = String(event?.type || '');
  return type.startsWith('pi.action_') || type === 'approval.resolved';
}

/** ADR-XW-0101：本会话里玄武起草、还等用户决定的候选技能。 */
export function skillCandidateViews(candidates) {
  return (Array.isArray(candidates) ? candidates : [])
    .filter(item => item && item.status === 'draft' && item.proposal_status === 'proposed' && item.proposal_id)
    .map(item => ({
      id: String(item.id),
      proposalId: String(item.proposal_id),
      kind: item.kind === 'revision' ? tx('s.piChatPendingActions.6') : tx('s.piChatPendingActions.7'),
      title: tx('s.piChatPendingActions.9', { skill_id: item.skill_id, value: text(item.description) || tx('s.piChatPendingActions.8') }),
      summary: text(item.change_summary),
      skillMd: text(item.skill_md),
      actionsJson: text(item.actions_json),
      revision: item.revision || null,
    }));
}
