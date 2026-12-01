import { useCallback, useEffect, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { circleApi } from '../../api/circle.js';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import { formatDateTime } from '../../utils/appTime.js';
import { MESSAGES_CHAT_INTENT, setNavigationIntent } from '../navigationIntent.js';
import { groupPeople, orgLine, personHint, personKey, personLine, tierLine } from './circleModel.js';
import './Circle.css';
import { tx } from '../../i18n/tx.js';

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
      setState({ loading: false, people: [], error: error.message || tx('s.circle.CirclePeoplePanel.1') });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const decide = async (memory, accept) => {
    if (busy) return;
    setBusy(memory.id);
    try {
      await (accept ? piMemoryApi.confirm(memory.id) : piMemoryApi.reject(memory.id));
      message.success(accept ? tx('s.circle.CirclePeoplePanel.2') : tx('s.circle.CirclePeoplePanel.3'));
      await load();
    } catch (error) {
      message.error(error.message || tx('s.circle.CirclePeoplePanel.4'));
    } finally {
      setBusy('');
    }
  };
  const openChat = navigateTo ? chatId => { setNavigationIntent(MESSAGES_CHAT_INTENT, chatId); navigateTo('messages'); } : null;
  return <CirclePeopleView busy={busy} onDecide={decide} onOpenChat={openChat} state={state} />;
}

export function CirclePeopleView({ busy = '', onDecide = () => {}, onOpenChat = null, state, initialKey = '' }) {
  const [selected, setSelected] = useState(initialKey);
  if (state.loading && state.people.length === 0) return <p className="circle-note">{tx('s.circle.CirclePeoplePanel.5')}</p>;
  if (state.error) return <p className="circle-note" role="alert">{state.error}</p>;
  if (state.people.length === 0) return <p className="circle-note">{tx('s.circle.CirclePeoplePanel.6')}</p>;
  const groups = groupPeople(state.people);
  const current = state.people.find(person => personKey(person) === selected) || groups[0]?.people[0];
  return (
    <div className="circle-people-layout">
      <nav aria-label={tx('s.circle.CirclePeoplePanel.7')} className="circle-people-list">
        {groups.map(group => (
          <section key={group.id}>
            <h3 className="ds-mono-label">{group.label} · {group.people.length}</h3>
            <ul>
              {group.people.map(person => (
                <li key={personKey(person)}>
                  <button aria-current={person === current ? 'true' : undefined} className={`circle-people-item${person === current ? ' active' : ''}`}
                    onClick={() => setSelected(personKey(person))} type="button">
                    <span className="circle-people-name">{person.name}{person.open_items ? <small>{person.open_items} {tx('s.circle.CirclePeoplePanel.8')}</small> : null}</span>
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
          <button className="btn btn-secondary" onClick={() => onOpenChat(person.direct_chat_id)} type="button"><MessageSquare size={14} /> {tx('s.circle.CirclePeoplePanel.9')}</button>
        ) : null}
      </header>
      <dl className="circle-facts">
        <div><dt>{tx('s.circle.CirclePeoplePanel.10')}</dt><dd>{person.last_at ? formatDateTime(person.last_at) : '—'}</dd></div>
        <div><dt>{tx('s.circle.CirclePeoplePanel.11')}</dt><dd>{person.week_messages ?? 0}</dd></div>
        <div><dt>{tx('s.circle.CirclePeoplePanel.12')}</dt><dd data-tone={person.open_items ? 'warning' : undefined}>{person.open_items ?? 0}</dd></div>
      </dl>

      <section className="circle-person-section">
        <h4 className="ds-mono-label">{tx('s.circle.CirclePeoplePanel.13')}{person.topics_at ? tx('s.circle.CirclePeoplePanel.14', { formatDateTime: formatDateTime(person.topics_at) }) : ''}</h4>
        {person.topics?.length ? (
          <ul className="circle-topics">
            {person.topics.map(topic => (
              <li key={`${topic.date}-${topic.text}`}>
                <time>{topic.date}</time>
                <span>{topic.text}</span>
                {onOpenChat ? <button className="messages-link circle-topic-link" onClick={() => onOpenChat(topic.chat_id)} type="button">{topic.chat_label || tx('s.circle.CirclePeoplePanel.15')}</button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="circle-line muted">{tx('s.circle.CirclePeoplePanel.16')}</p>}
      </section>

      {person.projects.length ? <p className="circle-line">{tx('s.circle.CirclePeoplePanel.17')} {person.projects.map(item => (item.role ? tx('s.circle.CirclePeoplePanel.18', { name: item.name, role: item.role }) : item.name)).join(tx('s.circle.CirclePeoplePanel.19'))}</p> : null}
      {tierLine(person.tier_override) ? <p className="circle-line">{tx('s.circle.CirclePeoplePanel.20')}{tierLine(person.tier_override)}</p> : null}

      <section className="circle-person-section">
        <h4 className="ds-mono-label">{tx('s.circle.CirclePeoplePanel.21')}</h4>
        {person.memories.map(memory => (
          <div className="circle-person-memory" key={memory.id}>
            <span>{memory.confirmed ? memory.content : <span className="circle-guess" title={tx('s.circle.CirclePeoplePanel.22')}>{memory.content}</span>}</span>
            {!memory.confirmed ? (
              <div className="circle-actions">
                <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onDecide(memory, true)} type="button">{tx('s.circle.CirclePeoplePanel.23')}</button>
                <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onDecide(memory, false)} type="button">{tx('s.circle.CirclePeoplePanel.24')}</button>
              </div>
            ) : null}
          </div>
        ))}
        {!person.memories.length && !person.projects.length ? <p className="circle-line muted">{tx('s.circle.CirclePeoplePanel.25')}</p> : null}
      </section>
    </article>
  );
}
