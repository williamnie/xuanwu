import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SkillCandidateCard } from '../PiChatSkillCandidates.jsx';
import { skillCandidateViews } from '../piChatPendingActions.js';
import { candidateOriginLabel, commandLabel, groupCandidates, ruleLevelLabel, ruleScopeLabel, triggerLabel } from './businessSkillsModel.js';
import { inboxCardActions, inboxCardView } from '../command-center/inboxItemsModel.js';
import { SkillCandidateReviseForm, SkillCandidateRevisionNote } from './SkillCandidateRevise.jsx';

const candidate = {
  id: 'c1', proposal_id: 'skill-candidate-c1', status: 'draft', proposal_status: 'proposed', kind: 'new', origin: 'discovery',
  skill_id: 'deploy-order', description: '上线 order-service', change_summary: 'Alice 两次请我上线', skill_md: '---\nname: deploy-order\n---\n步骤', actions_json: '{"schema_version":"xw.skill-actions.v1"}',
};

test('candidate cards in chat offer keep and delete only as secondary actions', () => {
  const views = skillCandidateViews([candidate, { ...candidate, id: 'c2', status: 'kept' }, { ...candidate, id: 'c3', proposal_status: 'rejected' }]);
  expect(views.map(view => view.id)).toEqual(['c1']);
  const html = renderToStaticMarkup(<SkillCandidateCard candidate={views[0]} />);
  for (const text of ['SKILL · 新技能', 'deploy-order：上线 order-service', 'Alice 两次请我上线', '查看技能内容', '留下', '改一下', '删除']) expect(html).toContain(text);
  expect(html).not.toContain('btn-primary');
  expect(renderToStaticMarkup(<SkillCandidateCard candidate={{ ...views[0], actionsJson: '' }} />)).toContain('说明型技能');
});

test('business skill model groups candidates and labels levels', () => {
  const groups = groupCandidates([candidate, { ...candidate, id: 'k', status: 'kept' }, { ...candidate, id: 'a', status: 'archived' }, { ...candidate, id: 'd', status: 'deleted' }]);
  expect([groups.pending.length, groups.kept.length, groups.closed.length]).toEqual([1, 1, 2]);
  expect(candidateOriginLabel(candidate)).toBe('玄武总结');
  expect(candidateOriginLabel({ kind: 'revision' })).toBe('修订');
  expect(ruleLevelLabel({ level: 'L2' })).toBe('L2 · 直接办');
  expect(ruleScopeLabel({ scope_kind: 'chat', label: 'Alice' })).toBe('会话 · Alice');
  expect(triggerLabel({ people: [{ label: 'Alice', sender_key: 'u1' }], chats: [{ id: 3 }] })).toBe('Alice、会话 3');
  expect(commandLabel({ argv: ['./deploy.sh', '{service}'], cwd: '~/ops' })).toBe('./deploy.sh {service}  （~/ops）');
});

test('skill_run inbox cards read as the usual way: do it, mark handled or reject, and still show the commands', () => {
  const inbox = { kind: 'skill_run', title: '部署订单服务', body: '技能：deploy-order\n$ ./deploy.sh order-service', chat: { source: 'dingtalk', label: 'Alice' } };
  expect(inboxCardActions(inbox).map(action => action.label)).toEqual(['照做', '已处理', '驳回']);
  expect(inboxCardView(inbox)).toMatchObject({ label: 'USUAL WAY · dingtalk · Alice', detail: `按上次的做法 · ${inbox.body}` });
});

test('revise form and status note tell the user what is happening', () => {
  const form = renderToStaticMarkup(<SkillCandidateReviseForm candidateId="c1" />);
  for (const text of ['要改什么', '交给玄武改', '取消']) expect(form).toContain(text);
  expect(form).not.toContain('btn-primary');
  expect(renderToStaticMarkup(<SkillCandidateRevisionNote revision={{ status: 'revising', instruction: '只允许 staging' }} />)).toContain('玄武正在按「只允许 staging」改');
  expect(renderToStaticMarkup(<SkillCandidateRevisionNote revision={{ status: 'failed', instruction: '用 bash', error: '解释器' }} />)).toContain('没改成「用 bash」：解释器');
  expect(renderToStaticMarkup(<SkillCandidateRevisionNote revision={null} />)).toBe('');
  expect(skillCandidateViews([{ ...candidate, revision: { status: 'revising', instruction: 'x' } }])[0].revision).toMatchObject({ status: 'revising' });
});
