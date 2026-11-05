import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { DecisionRow } from './MessagesChatDetail.jsx';
import { PiKnowsPanel, TellPi } from './MessagesPiPanel.jsx';
import { outcomeText, personLines } from './messagesPiModel.js';

// personal-agent-experience 5.4：结论写到做了哪一步、旁边是 Pi 认识的这个人、底部告诉 Pi。全部为构造数据。
const PERSON = {
  source: 'dingtalk', person_key: 'u1', name: '甲', tier_override: '', chats: 2, messages: 9, last_at: '',
  memories: [{ id: 'm1', content: '甲负责落地页开发', confirmed: true }, { id: 'm2', content: '甲常说"上 dev"指 app-dev', confirmed: false }],
  projects: [{ project_id: 'web', name: 'web', role: '落地页' }],
};

test('conclusion lines say how far Pi got', () => {
  expect(outcomeText({ state: 'done', issue: { id: 12, status: 'triage' } }, 'triage_issue')).toBe('建好了 issue #12，等你说开始');
  expect(outcomeText({ state: 'waiting' }, 'reply_draft')).toBe('草稿拟好了，等你发');
  expect(outcomeText({ state: 'replied' }, 'reply_draft')).toBe('你已经回过了，草稿收起来了');
  expect(outcomeText({ state: 'closed' }, 'todo')).toBe('待办处理完了');
  expect(outcomeText(null, 'ignore')).toBe('');
  const html = renderToStaticMarkup(<DecisionRow decision={{ id: 1, conclusion: 'triage_issue', purpose: '部署到 dev', memory_ids: [] }} onAction={() => {}} outcome={{ state: 'done', issue: { id: 12, status: 'todo' } }} />);
  expect(html).toContain('部署到 dev');
  expect(html).toContain('建好了 issue #12，排队中');
});

test('Pi knows panel shows the person and project beside the conversation; guesses are marked', () => {
  const html = renderToStaticMarkup(<PiKnowsPanel circle={{ person: PERSON, project: { name: 'web', fields: { summary: { value: '官网前端' } }, guessed: [] }, outcomes: [] }} />);
  for (const text of ['PI 认识的 甲', '在 web（落地页）', '2 个会话里找过你，共 9 条消息', '甲负责落地页开发', 'circle-guess', '项目 · web', '官网前端']) expect(html).toContain(text);
  expect(renderToStaticMarkup(<PiKnowsPanel circle={null} />)).toContain('在下面告诉我一句就行');
  expect(personLines({ chats: 0, messages: 0, projects: [] })).toEqual([]);
});

test('tell Pi box suggests one-line corrections', () => {
  const html = renderToStaticMarkup(<TellPi chatId={3} />);
  expect(html).toContain('告诉 PI');
  expect(html).toContain('不是这个项目，是 …');
});
