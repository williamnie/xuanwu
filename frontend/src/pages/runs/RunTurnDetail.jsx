import { useState } from 'react';
import { runsApi } from '../../api/runs.js';
import { ProviderExecutionBlock } from '../sessions/SessionTranscriptTurns.jsx';

export default function RunTurnDetail({ runId, reference }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  async function expand() {
    setOpen(true); setLoading(true); setError('');
    try { setDetail(await runsApi.getRunTurnDetail(runId, reference.turn_id, reference.session_id)); }
    catch (reason) { setError(`完整过程现在读不到：${reason.message || '请求失败，请重试'}`); }
    finally { setLoading(false); }
  }
  return <div className="session-provider-message-body">
    <button type="button" className="btn btn-secondary" disabled={loading} aria-expanded={open}
      onClick={() => open ? setOpen(false) : detail?.available ? setOpen(true) : expand()}>
      {loading ? '读取中…' : open ? '收起过程' : '看完整过程'}
    </button>
    {open && error ? <p role="status">{error}</p> : null}
    {open && detail?.available === false ? <p role="status">{detail.message}</p> : null}
    {open && (error || detail?.available === false) ? <button type="button" className="btn btn-secondary" disabled={loading} onClick={expand}>重试读取</button> : null}
    {open && detail?.available ? <ProviderExecutionBlock items={detail.items} provider="codex" /> : null}
  </div>;
}
