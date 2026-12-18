import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import OnboardingKnowStep from './OnboardingKnowStep.jsx';
import { OnboardingBoundariesStep } from './OnboardingSetupSteps.jsx';
import {
  cardSelection, doneCount, newProjects, pluginStage, profilesLine, removeLine, reportSentence, resumeHint, scheduleLine, shouldAutoOpen, sourceLabel,
} from './onboardingModel.js';

// 上手对话（personal-agent-experience 第 4 节）。全部为构造数据。
const steps = (overrides = {}) => Object.fromEntries(['tools', 'know', 'messages', 'contact', 'boundaries', 'report']
  .map(id => [id, { status: overrides[id] || 'pending', at: '' }]));
const CARD = {
  about: ['你在 Acme 做官网'],
  habits: ['回复用中文、简短', '部署前先建 issue'],
  projects: [
    { name: 'acme-web', path: '/r/acme-web', project_id: 'acme-web', line: '官网前端', mentions: 3, source: 'xuanwu' },
    { name: 'acme-site', path: '/r/acme-site', project_id: '', line: '', mentions: 2, source: 'codex' },
  ],
  counts: { codex: 12, claude_code: 3 }, model: 'fake', notes: [], created_at: '',
};

test('know card shows lines the user can drop, flags new repos and keeps one primary action', () => {
  const view = { phase: 'active', current_step: 'know', steps: steps(), know_card: CARD, authorized_dirs: [], profiles: null };
  const html = renderToStaticMarkup(<OnboardingKnowStep onSkip={() => {}} onTalk={() => {}} onView={() => {}} view={view} />);
  for (const text of ['读了 Codex 的 12 条和 Claude Code 的 3 条记忆', '2 个项目', '1 个还没加入玄武', '你在 Acme 做官网', '去掉：部署前先建 issue',
    '还没加入玄武', 'Codex / Claude 里提到 2 次', '都收下', '收下，1 个新项目也管起来', '有不对的，我说', '允许读 ~/Documents']) {
    expect(html).toContain(text);
  }
  expect(html.match(/btn-primary/g)).toHaveLength(1);
});

test('know step before scanning promises read-only, and after accepting reports the profile batch', () => {
  const fresh = renderToStaticMarkup(<OnboardingKnowStep onSkip={() => {}} onTalk={() => {}} onView={() => {}} view={{ steps: steps(), know_card: null }} />);
  expect(fresh).toContain('只读，不改任何文件');
  expect(fresh).toContain('开始看');
  const done = renderToStaticMarkup(<OnboardingKnowStep onSkip={() => {}} onTalk={() => {}} onView={() => {}} view={{
    steps: steps({ know: 'done' }), know_card: CARD, profiles: { total: 2, done: 1, failed: 0, running: true },
  }} />);
  expect(done).toContain('1 个项目都在');
  expect(done).toContain('正在给每个项目写名片（1 / 2）');
});

test('boundaries step explains defaults in one paragraph', () => {
  const html = renderToStaticMarkup(<OnboardingBoundariesStep done={false} onDone={() => {}} />);
  expect(html).toContain('回复我只起草，不替你发');
  expect(html).toContain('以后同类自动');
});

test('model helpers: gate, resume hint, selection and sentences', () => {
  expect(shouldAutoOpen({ phase: 'new' })).toBe(true);
  expect(shouldAutoOpen({ phase: 'dismissed' })).toBe(false);
  const view = { phase: 'dismissed', current_step: 'messages', steps: steps({ tools: 'skipped', know: 'done' }) };
  expect(doneCount(view)).toBe(2);
  expect(resumeHint(view)).toEqual({ left: 4, step: 'messages' });
  expect(resumeHint({ phase: 'done', steps: steps() })).toBeNull();
  expect(removeLine(cardSelection(CARD), 'habits', '回复用中文、简短').habits).toEqual(['部署前先建 issue']);
  expect(newProjects(CARD).map(project => project.name)).toEqual(['acme-site']);
  expect(sourceLabel({ codex: 0, claude_code: 0 })).toBe('没找到 Codex / Claude Code 的记忆');
  expect(profilesLine({ total: 3, done: 3, failed: 1, running: false })).toBe('名片写好了 2 个，1 个没写成');
  expect(reportSentence({ new_messages: 0 })).toContain('还没有消息进来');
  expect(reportSentence({ new_messages: 48, chats: 9, needs_you_total: 3, conclusions: { ignore: 12, todo: 2, unknown: 1 } }))
    .toBe('过去 24 小时收到 48 条消息，来自 9 段对话。有 3 件需要你。其余的我处理了：不用管 12 件、记成待办 2 件。');
  expect(scheduleLine({ workdays: [5, 1, 2, 3, 4], work_start: '09:00', work_end: '19:00', morning_brief: '08:45' }))
    .toBe('周一到周五 09:00–19:00 上班。下班后不打扰，早上 08:45 发一份简报。');
  expect(pluginStage({ installed: false })).toBe('install');
  expect(pluginStage({ installed: true, enabled: true }, { auth: { status: 'unauthorized' } })).toBe('login');
  expect(pluginStage({ installed: true, enabled: true, health: { reason: 'self_id_missing' } }, { auth: { status: 'authorized' } })).toBe('self');
});
