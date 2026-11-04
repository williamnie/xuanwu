import { expect, test } from 'bun:test';
import {
  ANNOTATION_CONCLUSIONS, annotationDraft, annotationSummary, changeDraftConclusion, conclusionOptions, labelsJsonl,
  replaceRunAnnotation, runFacts, runMeta, runStatusView, snapshotMessages, trimmedNotes, validateAnnotation, validationView,
} from './triageDebugModel.js';

// TD-5 第 7 节 / TD-1 10.2：构造的数据，不含真实会话。
const PROJECTS = [{ id: 'demo-project', name: 'Demo' }];

test('validateAnnotation requires one of the six expected conclusions', () => {
  expect(validateAnnotation({ expected_conclusion: '' }).errors.expected_conclusion).toBe('选择你期望的结论');
  expect(validateAnnotation({ expected_conclusion: 'needs_review' }).errors.expected_conclusion).toBe('结论不合法');
  expect(ANNOTATION_CONCLUSIONS).toEqual(['ignore', 'remember', 'reply_draft', 'todo', 'reminder', 'triage_issue']);
  const ok = validateAnnotation({ expected_conclusion: 'todo', note: '  要我自己做  ' }, { predicted: 'reply_draft' });
  expect(ok.valid).toBe(true);
  expect(ok.payload).toEqual({ expected_conclusion: 'todo', expected_project: '', note: '要我自己做' });
});

test('validateAnnotation rejects the conclusion Xuanwu already gave', () => {
  const checked = validateAnnotation({ expected_conclusion: 'reply_draft' }, { predicted: 'reply_draft' });
  expect(checked.valid).toBe(false);
  expect(checked.errors.expected_conclusion).toContain('判断没错不用标注');
});

test('triage_issue needs an existing project; other conclusions drop the project', () => {
  expect(validateAnnotation({ expected_conclusion: 'triage_issue' }, { projects: PROJECTS }).errors.expected_project).toBe('交给玄武做的事需要选择项目');
  expect(validateAnnotation({ expected_conclusion: 'triage_issue', expected_project: 'ghost' }, { projects: PROJECTS }).errors.expected_project).toBe('项目不存在');
  expect(validateAnnotation({ expected_conclusion: 'triage_issue', expected_project: 'demo-project' }, { projects: PROJECTS }).valid).toBe(true);
  expect(validateAnnotation({ expected_conclusion: 'ignore', expected_project: 'demo-project' }).payload.expected_project).toBe('');
  expect(changeDraftConclusion({ expected_conclusion: 'triage_issue', expected_project: 'demo-project', note: '' }, 'todo').expected_project).toBe('');
  expect(changeDraftConclusion({ expected_conclusion: '', expected_project: '', note: '' }, 'triage_issue').expected_conclusion).toBe('triage_issue');
});

test('note is limited to 200 characters after trimming', () => {
  expect(validateAnnotation({ expected_conclusion: 'ignore', note: `  ${'x'.repeat(200)}  ` }).valid).toBe(true);
  expect(validateAnnotation({ expected_conclusion: 'ignore', note: 'x'.repeat(201) }).errors.note).toContain('201');
});

test('conclusion options disable the predicted conclusion', () => {
  const options = conclusionOptions('ignore');
  expect(options.find(option => option.value === 'ignore').disabled).toBe(true);
  expect(options.filter(option => option.disabled)).toHaveLength(1);
  expect(options.find(option => option.value === 'todo').label).toBe('待办 · todo');
});

test('drafts, summaries and list replacement', () => {
  expect(annotationDraft(null)).toEqual({ expected_conclusion: '', expected_project: '', note: '' });
  const annotation = { expected_conclusion: 'todo', expected_project: '', note: 'n', predicted_conclusion: 'ignore' };
  expect(annotationDraft(annotation)).toEqual({ expected_conclusion: 'todo', expected_project: '', note: 'n' });
  expect(annotationSummary(annotation)).toBe('判断错了：玄武判为「不用管」，期望「待办」');
  const runs = [{ id: 1, annotation: null }, { id: 2, annotation: null }];
  expect(replaceRunAnnotation(runs, 2, annotation)).toEqual([{ id: 1, annotation: null }, { id: 2, annotation }]);
  expect(replaceRunAnnotation(runs, 2, undefined)[1].annotation).toBeNull();
});

test('run views: status, meta, facts, validation', () => {
  expect(runStatusView('applied')).toEqual({ label: 'APPLIED', tone: 'success' });
  expect(runStatusView('weird').label).toBe('WEIRD');
  const run = { status: 'invalid', trigger: 'quiet_window', model: 'demo-model', input_tokens: 400, output_tokens: 50, message_count: 2, created_at: 't' };
  expect(runMeta(run)).toBe('QUIET WINDOW · 2 MSG · 450 TOK');
  const facts = runFacts(run, { token_budget: 6000, tokens: { total: 420 } }, value => `@${value}`);
  expect(facts.map(fact => [fact.label, fact.value])).toEqual([
    ['STATUS', 'INVALID'], ['TRIGGER', 'QUIET WINDOW'], ['MODEL', 'demo-model'], ['TOKENS IN / OUT', '400 / 50'], ['CONTEXT / BUDGET', '420 / 6000'], ['AT', '@t'],
  ]);
  expect(facts[0].tone).toBe('error');
  expect(validationView('passed').tone).toBe('success');
  expect(validationView('invalid').text).toContain('schema');
});

test('snapshot marks segment vs context and explains trimming', () => {
  expect(snapshotMessages({ messages: [{ ref: 'm1', to_triage: true }, { ref: 'm0', to_triage: false }] }).map(item => item.role)).toEqual(['SEGMENT', 'CONTEXT']);
  expect(snapshotMessages(null)).toEqual([]);
  expect(trimmedNotes({ trimmed: { prior_messages: 3, memory_items: 0, truncated_blocks: ['memory'], over_budget: true } }))
    .toEqual(['裁掉 3 条上文', '截断：memory', '仍超出预算']);
});

test('labelsJsonl writes one TD-1 label per line', () => {
  const text = labelsJsonl({ labels: [{ segment_id: 'run-7', conclusion: 'todo', project: '', note: '', event_ids: ['e1'], predicted: 'ignore' }] });
  expect(text).toBe('{"segment_id":"run-7","conclusion":"todo","project":"","note":"","event_ids":["e1"]}\n');
  expect(labelsJsonl({ labels: [] })).toBe('');
});

test('a predicted triage_issue can be re-labelled only with a different project', () => {
  const options = conclusionOptions('triage_issue');
  const issue = options.find(option => option.value === 'triage_issue');
  expect(issue).toMatchObject({ predicted: true, disabled: false });
  expect(options.some(option => option.disabled)).toBe(false);
  const context = { predicted: 'triage_issue', predictedProjects: ['demo-project'], projects: [...PROJECTS, { id: 'other-project', name: 'Other' }] };
  expect(validateAnnotation({ expected_conclusion: 'triage_issue', expected_project: 'demo-project' }, context).errors.expected_project)
    .toBe('与玄武选的项目相同；只纠正项目时请选另一个项目');
  expect(validateAnnotation({ expected_conclusion: 'triage_issue', expected_project: 'other-project' }, context).valid).toBe(true);
  // 玄武没给项目（未归属）时，选任何已存在的项目都是纠正。
  expect(validateAnnotation({ expected_conclusion: 'triage_issue', expected_project: 'demo-project' }, { ...context, predictedProjects: [''] }).valid).toBe(true);
  expect(annotationSummary({ expected_conclusion: 'triage_issue', expected_project: 'other-project', predicted_conclusion: 'triage_issue' }))
    .toBe('项目归属错了：期望项目「other-project」');
});
