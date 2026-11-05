import { Send } from 'lucide-react';
import { useState } from 'react';
import { tellApi } from '../../api/circle.js';
import { introOf } from '../circle/circleModel.js';
import { personLines, TELL_HINTS } from './messagesPiModel.js';
import '../circle/Circle.css';
import './MessagesPi.css';

// 右侧"Pi 认识的 X"：认识就在旁边（原则 3），不另开一个管记忆的地方。
export function PiKnowsPanel({ circle }) {
  const person = circle?.person;
  const project = circle?.project;
  if (!person && !project) {
    return <aside className="messages-pi" aria-label="Pi 认识的"><p className="messages-pi-muted">这段对话我还不太了解。在下面告诉我一句就行。</p></aside>;
  }
  const intro = project ? introOf(project) : null;
  return (
    <aside className="messages-pi" aria-label="Pi 认识的">
      {person ? (
        <section>
          <span className="ds-mono-label">PI 认识的 {person.name}</span>
          {personLines(person).map(line => <p className="messages-pi-line" key={line}>{line}</p>)}
          {person.memories.map(memory => (
            <p className="messages-pi-line" key={memory.id}>{memory.confirmed ? memory.content : <span className="circle-guess" title="Pi 从消息里猜的">{memory.content}</span>}</p>
          ))}
          {!person.memories.length && !person.projects.length ? <p className="messages-pi-muted">还不了解他，只知道他找过你。</p> : null}
        </section>
      ) : null}
      {project ? (
        <section>
          <span className="ds-mono-label">项目 · {project.name}</span>
          {intro.summary ? <p className="messages-pi-line">{intro.summary}</p> : null}
          {intro.rows.slice(0, 3).map(row => <p className="messages-pi-line" key={row.id}><strong>{row.label}</strong> {row.lines.join('；')}</p>)}
        </section>
      ) : null}
    </aside>
  );
}

// 底部"告诉 Pi"：一句话纠正，Pi 改完回一句并能撤销（原则 2）。
export function TellPi({ chatId, onApplied }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);
  const send = async event => {
    event.preventDefault();
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    try {
      const result = await tellApi.tell(said, chatId);
      setText('');
      setLast({ ...result, undone: false, error: '' });
      if (result.undo_id) await onApplied?.();
    } catch (error) {
      setLast({ reply: '', receipt: '', undo_id: '', error: error.message || 'Pi 这次没听懂' });
    } finally {
      setBusy(false);
    }
  };
  const undo = async () => {
    try {
      await tellApi.undo(last.undo_id);
      setLast(current => ({ ...current, undone: true }));
      await onApplied?.();
    } catch (error) {
      setLast(current => ({ ...current, error: error.message || '没撤销成' }));
    }
  };
  return (
    <form className="messages-tell" onSubmit={send}>
      {last ? (
        <p className="messages-tell-result" role="status">
          {last.error ? <span className="messages-tell-error">{last.error}</span> : <>
            <span>{last.reply}</span>
            {last.receipt ? <span> {last.undone ? `已撤销：${last.receipt}` : last.receipt}</span> : null}
            {last.undo_id && !last.undone ? <button className="messages-link" onClick={undo} type="button">撤销</button> : null}
          </>}
        </p>
      ) : null}
      <label>
        <span className="ds-mono-label">告诉 PI</span>
        <input maxLength={500} onChange={event => setText(event.target.value)} placeholder={`比如：${TELL_HINTS.join(' / ')}`} value={text} />
        <button aria-label="告诉 Pi" className="messages-icon-btn" disabled={!text.trim() || busy} type="submit"><Send size={14} /></button>
      </label>
    </form>
  );
}
