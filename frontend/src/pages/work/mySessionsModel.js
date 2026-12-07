import { withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

// /api/agent-sessions/recent（app.agent_session_list.v1）→「我的会话」一行一个。
// 在问你 warning、还开着 running、已结束 idle，与首页「你的会话」同一套 status-dot。
export function mySessionRows(result) {
  return (result?.sessions || []).map(session => ({
    id: session.id,
    title: session.title || session.id,
    note: session.summary || '',
    tone: session.asking ? 'warning' : session.open ? 'running' : 'idle',
    meta: [
      session.asking ? tx('s.work.mySessionsModel.1') : session.open ? tx('s.work.mySessionsModel.2') : tx('s.work.mySessionsModel.3'),
      agentLabel(session.agent),
      session.project || '',
      session.machine || '',
      formatTime(session.last_active_at),
    ].filter(Boolean).join(' · '),
  }));
}

function agentLabel(agent) {
  if (agent === 'codex') return 'Codex';
  if (agent === 'claude') return 'Claude';
  return agent || '';
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, withAppTimeZone({ hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
}
