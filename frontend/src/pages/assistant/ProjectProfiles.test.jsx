import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProjectProfilesView } from './ProjectProfilesPanel.jsx';
import { fieldStatus, inputToValue, pendingCount, valueLines, valueToInput } from './projectProfileModel.js';
import { ASSISTANT_SECTIONS } from './assistantNavigation.js';

// TD-10：项目名片页面。全部为构造数据。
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

test('profile page shows status, evidence and suggestions; only the draft button is primary', () => {
  const html = renderToStaticMarkup(<ProjectProfilesView currentId="web" profile={PROFILE} projects={[{ id: 'web', name: 'web' }]} repos={[{ name: 'other', path: '/x/other', candidates: 3 }]} />);
  for (const text of ['你写的', '推断', '已确认', '依据', 'README.md', 'Pi 建议改为：官网与落地页前端', '采用建议', '没问题', '让 Pi 重新起草', 'dev · https://dev.acme.test · ./deploy.sh dev', '甲（落地页）', 'other', '3 条记忆']) {
    expect(html).toContain(text);
  }
  expect(html.match(/btn-primary/g)).toHaveLength(1);
  expect(pendingCount(PROFILE)).toBe(4);
  expect(ASSISTANT_SECTIONS.map(section => section.id)).toContain('projects');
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
