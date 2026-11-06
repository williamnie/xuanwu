import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CirclePeopleView } from '../circle/CirclePeoplePanel.jsx';
import { CircleProjectsView } from '../circle/CircleProjectsPanel.jsx';
import { batchLine, introOf, personLine } from '../circle/circleModel.js';
import { fieldStatus, inputToValue, valueLines, valueToInput } from './projectProfileModel.js';
import { ASSISTANT_SECTIONS } from './assistantNavigation.js';

// TD-10 名片与圈子（personal-agent-experience 5.3）。全部为构造数据。
const field = (value, extra = {}) => ({ value, origin: 'inferred', confirmed: false, confidence: 'medium', evidence: [], suggestion: null, updated_at: '', ...extra });
const PROFILE = {
  revision: 2, drafted_at: '2026-11-05T08:00:00.000Z', draft_model: 'fake/model', draft_notes: [],
  fields: {
    summary: field('官网前端', { confirmed: true, origin: 'user', suggestion: { value: '官网与落地页前端', evidence: [{ label: 'README.md' }] } }),
    aliases: field(['官网'], { evidence: [{ kind: 'repo', label: 'README.md' }] }),
    repo_url: field('https://github.com/acme/web.git', { confidence: 'high', confirmed: true }),
    domains: field([]), environments: field([{ name: 'dev', url: 'https://dev.acme.test', deploy: './deploy.sh dev' }]),
    people: field([{ name: '甲', role: '落地页' }]), notes: field(''),
  },
};

test('circle project reads like an intro: guessed parts are marked, one ask at the bottom, one primary for the batch', () => {
  const project = { project_id: 'web', name: 'web', local: true, drafted_at: PROFILE.drafted_at, fields: PROFILE.fields, guessed: ['aliases', 'environments', 'people'], suggestions: ['summary'], recent: [{ id: 7, title: '修导出', status: 'done' }], chats: 1 };
  const html = renderToStaticMarkup(<CircleProjectsView currentId="web" onSelect={() => {}} state={{ loading: false, projects: [project], needing: 2, batch: null, error: '' }} />);
  for (const text of ['还有 2 个项目没有介绍', '一次写好', '官网前端', '大家叫它', 'circle-guess', 'dev · https://dev.acme.test · ./deploy.sh dev', '甲（落地页）',
    '#7 修导出（完成）', 'Pi 建议把「简介」改成：官网与落地页前端', '有 3 处是我猜的', '都对', '有不对的，改一下', '让我重新整理一遍']) {
    expect(html).toContain(text);
  }
  expect(html.match(/btn-primary/g)).toHaveLength(1);
  expect(introOf(project).rows.map(row => row.id)).toEqual(['aliases', 'environments', 'people', 'repo_url']);
  expect(batchLine({ running: true, done: 1, total: 3 }, 0)).toBe('正在给项目写介绍（1 / 3）…');
  expect(ASSISTANT_SECTIONS.map(section => section.id)).toEqual(['projects', 'people']);
});

test('circle people: what Pi remembers, guesses can be confirmed', () => {
  const html = renderToStaticMarkup(<CirclePeopleView state={{ loading: false, error: '', people: [{
    source: 'dingtalk', person_key: 'u1', name: '甲', tier_override: 'context_only', chats: 2, messages: 5, last_at: '',
    memories: [{ id: 'm1', content: '甲负责落地页', confirmed: false }], projects: [{ project_id: 'web', name: 'web', role: '落地页' }],
    title: '前端开发', departments: ['Web 组'], relation: 'reports_to_you', relation_label: '汇报给你', week_messages: 6, direct_chat_id: 3, open_items: 1,
    topics: [{ date: '11-06', text: '工具页推正式', chat_id: 3, chat_label: '甲' }], topics_at: '', group: 'frequent',
  }, {
    source: 'dingtalk', person_key: 'u2', name: '乙', tier_override: '', chats: 1, messages: 1, last_at: '', memories: [], projects: [],
    title: '', departments: [], relation: 'other_department', relation_label: '跨部门', week_messages: 0, direct_chat_id: 0, open_items: 0, topics: [], topics_at: '', group: 'other_department',
  }] }} onOpenChat={() => {}} />);
  for (const text of ['本周常找你 · 1', '跨部门 · 1', '甲', '前端开发 · Web 组 · 汇报给你', '1 件', '本周消息', '工具页推正式', '打开单聊',
    'dingtalk · 2 个会话 · 5 条消息', '在 web（落地页）', '你定的规则：只当背景看', '甲负责落地页', '对', '不对']) expect(html).toContain(text);
  expect(personLine({ source: 'feishu', chats: 0, messages: 0 })).toBe('feishu');
});

test('edit text round-trips for each field kind', () => {
  expect(inputToValue('environments', 'dev | https://d | ./deploy.sh dev\nprod')).toEqual([
    { name: 'dev', url: 'https://d', deploy: './deploy.sh dev' }, { name: 'prod', url: '', deploy: '' },
  ]);
  expect(inputToValue('people', '甲 | 前端\n\n乙')).toEqual([{ name: '甲', role: '前端' }, { name: '乙', role: '' }]);
  expect(inputToValue('list', ' a \n\nb')).toEqual(['a', 'b']);
  expect(valueToInput('people', [{ name: '甲', role: '前端' }])).toBe('甲 | 前端');
  expect(valueLines('text', '')).toEqual([]);
  expect(fieldStatus(field([]))).toEqual({ label: '空', tone: 'muted' });
});
