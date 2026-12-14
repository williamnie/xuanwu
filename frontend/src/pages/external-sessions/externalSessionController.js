import { agentSessionsApi } from '../../api/agentSessions.js';
import { getAuthToken } from '../../api/authToken.js';
import { tx } from '../../i18n/tx.js';

const memory = new Map();
let memoryIdentity;
const terminal = status => ['completed', 'failed'].includes(status);
const errorText = error => ['TypeError', 'AbortError'].includes(error?.name) ? tx('s.external-sessions.externalSessionController.1') : error?.message || tx('s.external-sessions.externalSessionController.2');
export const sessionMessageLabel = message => ({ sending: message.reason ? tx('s.external-sessions.externalSessionController.4') : tx('s.external-sessions.externalSessionController.5'), delivered: tx('s.external-sessions.externalSessionController.6'), running: tx('s.external-sessions.externalSessionController.7'), waiting_approval: tx('s.external-sessions.externalSessionController.8'), completed: tx('s.external-sessions.externalSessionController.9'), failed: tx('s.external-sessions.externalSessionController.10') })[message.status] || tx('s.external-sessions.externalSessionController.11');
export const sessionMessageTone = message => message.status === 'failed' ? 'failed' : message.status === 'completed' ? 'completed' : message.status === 'waiting_approval' || (message.status === 'sending' && message.reason) ? 'waiting' : 'running';

// Page-local polling; only drafts and unmerged messages survive navigation in memory.
export function createExternalSessionController({ id, onChange, api = agentSessionsApi, identity = getAuthToken, createId = () => `web-${crypto.randomUUID()}`, setTimer = setTimeout, clearTimer = clearTimeout, drafts = memory }) {
  const scope = identity();
  if (drafts === memory && memoryIdentity !== scope) { memory.clear(); memoryIdentity = scope; }
  let state = { session: null, loading: true, error: '', sending: false, draft: '', local: [], ...drafts.get(id) };
  let disposed = false, active = null, timer = null, paused = false;
  const currentIdentity = () => identity() === scope;
  const publish = patch => {
    if (!currentIdentity()) return;
    state = { ...state, ...patch };
    drafts.set(id, { draft: state.draft, local: state.local });
    if (drafts.size > 20) drafts.delete(drafts.keys().next().value);
    if (!disposed) onChange(state);
  };
  const reconcile = session => {
    const receipts = new Map((session.messages || []).map(message => [message.client_message_id, message]));
    const visible = new Set(session.turns.map(turn => turn.message_id).filter(Boolean));
    let draft = state.draft;
    const local = state.local.flatMap(item => {
      const receipt = receipts.get(item.client_message_id);
      if (!receipt) return [item];
      if (draft.trim() === item.text) draft = '';
      return visible.has(receipt.message_id) ? [] : [{ ...item, receipt, error: '' }];
    });
    publish({ session, local, draft, loading: false, error: '' });
  };
  const refresh = async () => {
    if (disposed || paused || active) return;
    const controller = new AbortController(); active = controller;
    try {
      const session = await api.get(id, { signal: controller.signal });
      if (!disposed && !controller.signal.aborted) reconcile(session);
    } catch (error) {
      if (!disposed && !controller.signal.aborted) publish({ error: errorText(error), loading: false });
    } finally { if (active === controller) active = null; }
  };
  const schedule = () => {
    if (disposed || paused) return;
    timer = setTimer(async () => { timer = null; await refresh(); schedule(); }, 5000);
  };
  const send = async (text, retryId) => {
    text = text.trim();
    if (disposed || state.sending || !state.session?.continuation?.can_reply || !text) return;
    if (text.length > 4000) { publish({ error: tx('s.external-sessions.externalSessionController.12') }); return; }
    if (state.local.some(item => !item.error && !terminal(item.receipt?.status))) return;
    const previous = state.local.find(item => retryId ? item.client_message_id === retryId : item.error && item.text === text);
    if (retryId && !previous) return;
    const client_message_id = previous?.client_message_id || createId();
    const item = { text, client_message_id, at: previous?.at || new Date().toISOString(), receipt: null, error: '' };
    publish({ local: [...state.local.filter(value => value.client_message_id !== client_message_id), item].slice(-20), sending: true, error: '' });
    const controller = new AbortController();
    let timeout;
    try {
      const receipt = await Promise.race([
        api.send(id, { text, client_message_id }, { signal: controller.signal }),
        new Promise((_, reject) => { timeout = setTimer(() => { reject(new Error(tx('s.external-sessions.externalSessionController.13'))); controller.abort(); }, 30000); }),
      ]);
      publish({ local: state.local.map(value => value.client_message_id === client_message_id && !value.receipt ? { ...value, receipt } : value), draft: state.draft.trim() === text ? '' : state.draft, sending: false });
      if (!disposed) void refresh();
    } catch (error) {
      // A polled receipt/turn wins over a delayed transport failure.
      publish({ local: state.local.map(value => value.client_message_id === client_message_id && !value.receipt ? { ...value, error: errorText(error) } : value), sending: false });
    } finally { clearTimer(timeout); }
  };
  // 回答 agent 在续聊里弹的原生授权：只交 agent 给的那几个选项，交完立刻重读，状态以中心为准。
  const approve = async (message, option) => {
    if (disposed || state.approving || !message?.approval) return;
    publish({ approving: message.message_id, error: '' });
    try {
      await api.approve(id, { message_id: message.message_id, approval_id: message.approval.id, option });
      publish({ approving: '' });
      if (!disposed) void refresh();
    } catch (error) {
      // 先重读（那条授权可能已被别处答掉或过期），再把原因留在页面上，免得被重读清掉。
      if (!disposed) await refresh();
      publish({ approving: '', error: tx('s.external-sessions.approval.failed', { reason: errorText(error) }) });
    }
  };
  return {
    getState: () => state,
    approve,
    start: () => { void refresh(); schedule(); },
    refresh,
    draft: draft => publish({ draft }),
    send,
    edit: item => publish({ draft: item.text, local: state.local.filter(value => value !== item) }),
    visibility: visible => {
      paused = !visible;
      if (timer !== null) clearTimer(timer); timer = null;
      if (paused) { active?.abort(); active = null; }
      else { void refresh(); schedule(); }
    },
    dispose: () => { disposed = true; if (timer !== null) clearTimer(timer); active?.abort(); },
  };
}
