import { useCallback, useEffect, useState } from 'react';
import { circleApi } from '../../api/circle.js';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import { formatDateTime } from '../../utils/appTime.js';
import { personLine, tierLine } from './circleModel.js';
import './Circle.css';

// 圈子 · 人：Pi 从消息里认识的人。记住的关于他的事，猜的那条点"对"或"不对"。
export default function CirclePeoplePanel() {
  const [state, setState] = useState({ loading: true, people: [], error: '' });
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try {
      const data = await circleApi.people();
      setState({ loading: false, people: data.people || [], error: '' });
    } catch (error) {
      setState({ loading: false, people: [], error: error.message || '读不到人' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const decide = async (memory, accept) => {
    if (busy) return;
    setBusy(memory.id);
    try {
      await (accept ? piMemoryApi.confirm(memory.id) : piMemoryApi.reject(memory.id));
      message.success(accept ? '记下了' : '好，这条不算');
      await load();
    } catch (error) {
      message.error(error.message || '没做成');
    } finally {
      setBusy('');
    }
  };
  return <CirclePeopleView busy={busy} onDecide={decide} state={state} />;
}

export function CirclePeopleView({ busy = '', onDecide = () => {}, state }) {
  if (state.loading && state.people.length === 0) return <p className="circle-note">正在读…</p>;
  if (state.error) return <p className="circle-note" role="alert">{state.error}</p>;
  if (state.people.length === 0) return <p className="circle-note">还没认识谁。接上钉钉或飞书后，同事发来消息我就会记住他们。</p>;
  return (
    <ul className="circle-people">
      {state.people.map(person => (
        <li className="circle-person" key={`${person.source}:${person.person_key}`}>
          <div className="circle-person-head">
            <strong>{person.name}</strong>
            <span className="ds-mono-label">{personLine(person)}</span>
            {person.last_at ? <small>最近 {formatDateTime(person.last_at)}</small> : null}
          </div>
          {person.projects.length ? <p className="circle-line">在 {person.projects.map(item => (item.role ? `${item.name}（${item.role}）` : item.name)).join('、')}</p> : null}
          {tierLine(person.tier_override) ? <p className="circle-line">你定的规则：{tierLine(person.tier_override)}</p> : null}
          {person.memories.map(memory => (
            <div className="circle-person-memory" key={memory.id}>
              <span>{memory.confirmed ? memory.content : <span className="circle-guess" title="Pi 从消息里猜的">{memory.content}</span>}</span>
              {!memory.confirmed ? (
                <div className="circle-actions">
                  <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onDecide(memory, true)} type="button">对</button>
                  <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onDecide(memory, false)} type="button">不对</button>
                </div>
              ) : null}
            </div>
          ))}
          {!person.memories.length && !person.projects.length ? <p className="circle-line muted">还不了解他，只知道他找过你。</p> : null}
        </li>
      ))}
    </ul>
  );
}
