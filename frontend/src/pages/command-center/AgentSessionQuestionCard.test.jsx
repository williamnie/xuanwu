import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import AgentSessionQuestionCard from './AgentSessionQuestionCard.jsx';
import { taskRequestCards } from './taskRequestsModel.js';
import { isInboxRefreshEvent } from './inboxController.js';
const card={subject_ref:{type:'agent_session',id:'codex:demo'},headline:'修复会话卡',body:'需要我继续吗？',source:'project · mini',label:'codex · 在问你'};
test('question card reuses request layout with title, summary, project/machine and secondary actions',()=>{
  const html=renderToStaticMarkup(<AgentSessionQuestionCard card={card} />);
  for(const text of ['修复会话卡','需要我继续吗？','project · mini','看会话','先不看']) expect(html).toContain(text);
  expect(html).toContain('ds-request-card'); expect(html).not.toContain('btn-primary');
  expect(taskRequestCards([{key:'agent_session_questions:codex:demo',source:'agent_session_questions',agent_session:card}])[0]).toMatchObject({kind:'agent_session',session:card});
  expect(isInboxRefreshEvent({type:'agent_session.changed'})).toBe(true);
  expect(isInboxRefreshEvent({type:'app.feed_changed'})).toBe(false);
});
