import { useCallback, useEffect, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { circleApi } from '../../api/circle.js';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import { formatDateTime } from '../../utils/appTime.js';
import { MESSAGES_CHAT_INTENT, setNavigationIntent } from '../navigationIntent.js';
import { groupPeople, orgLine, personHint, personKey, personLine, tierLine } from './circleModel.js';
import './Circle.css';

// 圈子 · 人（personal-agent-experience 10.5）：左栏按"本周常找你 / 同部门 / 跨部门 / 其他"分组，
// 右栏是这个人：通讯录里的职位部门和你的关系、最近在聊（点开看原话）、Pi 记住的（猜的点"对"或"不对"）。
export default function CirclePeoplePanel({ navigateTo }) {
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
  const openChat = navigateTo ? chatId => { setNavigationIntent(MESSAGES_CHAT_INTENT, chatId); navigateTo('messages'); } : null;
  return <CirclePeopleView busy={busy} onDecide={decide} onOpenChat={openChat} state={state} />;
}

export function CirclePeopleView({ busy = '', onDecide = () => {}, onOpenChat = null, state, initialKey = '' }) {
  const [selected, setSelected] = useState(initialKey);
  if (state.loading && state.people.length === 0) return <p className="circle-note">正在读…</p>;
  if (state.error) return <p className="circle-note" role="alert">{state.error}</p>;
  if (state.people.length === 0) return <p className="circle-note">还没认识谁。接上钉钉或飞书后，同事发来消息我就会记住他们。</p>;
  const groups = groupPeople(state.people);
  const current = state.people.find(person => personKey(person) === selected) || groups[0]?.people[0];
  return (
    <div className="circle-people-layout">
      <nav aria-label="人" className="circle-people-list">
        {groups.map(group => (
          <section key={group.id}>
            <h3 className="ds-mono-label">{group.label} · {group.people.length}</h3>
            <ul>
              {group.people.map(person => (
                <li key={personKey(person)}>
                  <button aria-current={person === current ? 'true' : undefined} className={`circle-people-item${person === current ? ' active' : ''}`}
                    onClick={() => setSelected(personKey(person))} type="button">
                    <span className="circle-people-name">{person.name}{person.open_items ? <small>{person.open_items} 件</small> : null}</span>
                    <span className="circle-people-meta">{[person.title, person.relation_label].filter(Boolean).join(' · ') || person.source}</span>
                    {personHint(person) ? <span className="circle-people-hint">{personHint(person)}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {current ? <PersonDetail busy={busy} onDecide={onDecide} onOpenChat={onOpenChat} person={current} /> : null}
    </div>
  );
}

function PersonDetail({ busy, onDecide, onOpenChat, person }) {
  return (
    <article className="circle-person">
      <header className="circle-person-head">
        <div>
          <strong>{person.name}</strong>
          <p className="circle-line">{orgLine(person)}</p>
          {person.title || person.relation_label ? <p className="circle-line muted">{personLine(person)}</p> : null}
        </div>
        {onOpenChat && person.direct_chat_id ? (
          <button className="btn btn-secondary" onClick={() => onOpenChat(person.direct_chat_id)} type="button"><MessageSquare size={14} /> 打开单聊</button>
        ) : null}
      </header>
      <dl className="circle-facts">
        <div><dt>最近联系</dt><dd>{person.last_at ? formatDateTime(person.last_at) : '—'}</dd></div>
        <div><dt>本周消息</dt><dd>{person.week_messages ?? 0}</dd></div>
        <div><dt>开着的事</dt><dd data-tone={person.open_items ? 'warning' : undefined}>{person.open_items ?? 0}</dd></div>
      </dl>

      <section className="circle-person-section">
        <h4 className="ds-mono-label">最近在聊{person.topics_at ? ` · ${formatDateTime(person.topics_at)} 写的` : ''}</h4>
        {person.topics?.length ? (
          <ul className="circle-topics">
            {person.topics.map(topic => (
              <li key={`${topic.date}-${topic.text}`}>
                <time>{topic.date}</time>
                <span>{topic.text}</span>
                {onOpenChat ? <button className="messages-link circle-topic-link" onClick={() => onOpenChat(topic.chat_id)} type="button">{topic.chat_label || '原话'}</button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="circle-line muted">还没写。最近一周和他聊得多了，Pi 会在后台按周总结。</p>}
      </section>

      {person.projects.length ? <p className="circle-line">在 {person.projects.map(item => (item.role ? `${item.name}（${item.role}）` : item.name)).join('、')}</p> : null}
      {tierLine(person.tier_override) ? <p className="circle-line">你定的规则：{tierLine(person.tier_override)}</p> : null}

      <section className="circle-person-section">
        <h4 className="ds-mono-label">Pi 记住的</h4>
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
      </section>
    </article>
  );
}
