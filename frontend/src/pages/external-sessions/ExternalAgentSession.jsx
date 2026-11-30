import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Copy, RefreshCw } from 'lucide-react';
import TurtleLoader from '../../components/TurtleLoader.jsx';
import { message as toast } from '../../store/toastStore.js';
import { ComposerActions } from '../sessions/SessionComposerActions.jsx';
import { createExternalSessionController, sessionMessageLabel, sessionMessageTone } from './externalSessionController.js';
import ExternalSessionMarkdown from './ExternalSessionMarkdown.jsx';
import '../sessions/Sessions.css';
import '../sessions/SessionComposer.css';
import './ExternalAgentSession.css';

export default function ExternalAgentSession({ sessionId, navigateTo, onPageContextChange, createController = createExternalSessionController }) {
  const [state, setState] = useState(null);
  const controller = useRef(null), scroller = useRef(null), initialScroll = useRef(true), followLatest = useRef(true);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    onPageContextChange?.({ page_id: 'runs', session_id: sessionId, interaction_surface: 'provider-session' });
  }, [onPageContextChange, sessionId]);
  useEffect(() => {
    const current = createController({ id: sessionId, onChange: setState });
    controller.current = current;
    setState(current.getState());
    current.start();
    const visibility = () => current.visibility(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    if (document.hidden) visibility();
    return () => { controller.current = null; current.dispose(); document.removeEventListener('visibilitychange', visibility); };
  }, [createController, sessionId]);
  useEffect(() => {
    const list = scroller.current;
    if (!list || !state?.session) return;
    if (initialScroll.current || followLatest.current) list.scrollTop = list.scrollHeight;
    initialScroll.current = false;
  }, [state?.session, state?.local.length]);
  const session = state?.session;
  const pending = state?.local.some(item => !item.error && !['completed', 'failed'].includes(item.receipt?.status));
  const canReply = session?.continuation?.can_reply === true && !pending && !state.sending;
  const submit = event => { event?.preventDefault(); if (canReply) void controller.current?.send(state.draft); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(session.resume_command); toast.success('继续命令已复制'); }
    catch { toast.error('复制失败，请选择下方命令复制'); }
  };
  const copyText = async text => {
    try { await navigator.clipboard.writeText(text); toast.success('已复制，可粘贴到电脑上的会话里'); }
    catch { toast.error('复制失败，请选中消息文字复制'); }
  };
  const receipts = new Map((session?.messages || []).map(item => [item.message_id, item]));
  const visible = new Set(session?.turns.map(turn => turn.message_id).filter(Boolean));
  const local = (state?.local || []).filter(item => !item.receipt || !visible.has(item.receipt.message_id));
  const orphaned = (session?.messages || []).filter(item => !visible.has(item.message_id) && !local.some(value => value.client_message_id === item.client_message_id));
  // 没送进会话的消息不会成为会话轮次，按时间插回对话里，免得排在之后的轮次后面。
  const timeline = [...(session?.turns || []).map(turn => ({ at: turn.at, turn })), ...orphaned.map(message => ({ at: message.created_at, message }))]
    .map((entry, index) => ({ ...entry, index })).sort((x, y) => (Date.parse(x.at) || 0) - (Date.parse(y.at) || 0) || x.index - y.index);
  const renderTurn = turn => <article className="external-session-turn" key={turn.seq}>
    {turn.user ? <div className="external-session-user"><div className="external-session-message-header"><span className="ds-mono-label">你</span><time dateTime={turn.at}>{formatTime(turn.at)}</time></div><ExternalSessionMarkdown text={turn.user} /></div> : null}
    {turn.message_id && receipts.has(turn.message_id) ? <MessageStatus message={receipts.get(turn.message_id)} /> : null}
    {turn.assistant ? <div className="external-session-assistant"><div className="ds-mono-label">{session.agent}</div><ExternalSessionMarkdown text={turn.assistant} /></div> : null}
  </article>;
  const renderOrphan = item => item.text ? <article className="external-session-turn" key={item.message_id}>
    <div className="external-session-user"><div className="external-session-message-header"><span className="ds-mono-label">{item.client_message_id.startsWith('own-session-link-') ? '玄武代发' : '你'}</span><time dateTime={item.created_at}>{formatTime(item.created_at)}</time></div><ExternalSessionMarkdown text={item.text} /></div>
    <MessageStatus message={item} />
    {item.status === 'failed' ? <div className="external-session-actions">
      <button className="btn btn-secondary" type="button" onClick={() => copyText(item.text)}><Copy size={14} />复制内容</button>
      <button className="btn btn-secondary" type="button" disabled={!session?.continuation?.can_reply} onClick={() => controller.current?.draft(item.text)}>放进输入框</button>
    </div> : null}
  </article> : <MessageStatus key={item.message_id} message={item} />;
  return <section className="external-agent-session" aria-label="电脑上的会话">
    <header className="external-session-header">
      <button className="btn btn-secondary" type="button" onClick={() => navigateTo?.('inbox')}><ArrowLeft size={14} />待我处理</button>
      <div className="external-session-heading"><div className="ds-mono-label">{session?.agent || 'AGENT'} · 电脑上的会话</div><h1>{session?.title || '正在读取会话…'}</h1><div className="external-session-meta">{[session?.project, session?.branch, session?.machine].filter(Boolean).join(' · ')}</div></div>
      <button className="btn btn-secondary" type="button" aria-label="刷新会话" onClick={() => controller.current?.refresh()}><RefreshCw size={14} /></button>
    </header>
    {state?.error ? <div className="external-session-error" role="alert">{state.error}<button className="btn btn-secondary" type="button" onClick={() => controller.current?.refresh()}>重试</button></div> : null}
    {!state || state.loading ? <div className="external-session-loading"><TurtleLoader label="正在读取会话…" /></div> : <div className="external-session-transcript" ref={scroller} onScroll={event => { const list = event.currentTarget; followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 120; }}>
      <div className="external-session-turns">
        {session?.turns.length === 0 ? <p className="external-session-meta">还没有上报的对话。</p> : null}
        {timeline.map(entry => entry.turn ? renderTurn(entry.turn) : renderOrphan(entry.message))}
        {local.map(item => <article className="external-session-turn" key={item.client_message_id}>
          <div className="external-session-user"><div className="external-session-message-header"><span className="ds-mono-label">你</span><time dateTime={item.at}>{formatTime(item.at)}</time></div><ExternalSessionMarkdown text={item.text} /></div>
          <MessageStatus message={item.error ? { status: 'failed', reason: item.error } : item.receipt || { status: 'sending' }} />
          {item.error ? <button className="btn btn-secondary" disabled={state.sending || !canReply} type="button" onClick={() => controller.current?.send(item.text, item.client_message_id)}>重试发送</button> : item.receipt?.status === 'failed' ? <div className="external-session-actions">
            <button className="btn btn-secondary" type="button" onClick={() => copyText(item.text)}><Copy size={14} />复制内容</button>
            <button className="btn btn-secondary" type="button" onClick={() => controller.current?.edit(item)}>重新编辑</button>
          </div> : null}
        </article>)}
      </div>
    </div>}
    {session ? <footer className="external-session-footer">
      {session.agent === 'codex' ? <p className="external-session-meta">手机或网页续聊后，桌面 Codex App 需重新打开此会话才能看到新内容。</p> : null}
      {!canReply || session.continuation?.reason ? <p className="external-session-reason" role="status">{state.sending ? '正在发送…' : session.continuation?.reason || (pending ? '消息已送达，回复会自动更新' : '此会话暂时无法续聊')}</p> : null}
      <form className="session-composer" onSubmit={submit}>
        <div className={`prompt-editor-shell composer${focused ? ' focused' : ''}`}>
          <textarea className="external-session-input" aria-label="回复电脑上的会话" placeholder={`给 ${session.agent} 说一句…`} value={state.draft} disabled={!canReply} maxLength={4000} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChange={event => controller.current?.draft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) submit(event); }} />
          <div className="prompt-composer-footer"><span className="external-session-meta">沿用会话权限 · Ctrl / ⌘ Enter 发送</span><ComposerActions selectedId={canReply ? session.id : ''} canSend={Boolean(state.draft.trim())} sending={state.sending} /></div>
        </div>
      </form>
      {session.resume_command ? <div className="external-session-resume"><button className="btn btn-secondary" type="button" onClick={copy}><Copy size={14} />复制继续命令</button><code>{session.resume_command}</code></div> : null}
    </footer> : null}
  </section>;
}
function MessageStatus({ message }) {
  return <div className="external-session-message-status" role="status"><span className="external-session-badge" data-tone={sessionMessageTone(message)}>{sessionMessageLabel(message)}</span>{message.reason ? <span>{message.reason}</span> : null}</div>;
}
function formatTime(value) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN') : '';
}
