// TD-5 第 7 节 / TD-1 10.2：处理记录 · 分拣调试的纯函数模型。组件只做渲染；取值、映射、表单校验都在这里。
import { conclusionView } from '../messages/messagesModel.js';
import { tx } from '../../i18n/tx.js';

export { conclusionView };

/** 期望结论只能是模型可输出的六种（needs_review / superseded 是系统结论，不作标准答案）。顺序同 TD-1 10.2 标注表。 */
export const ANNOTATION_CONCLUSIONS = ['ignore', 'remember', 'reply_draft', 'todo', 'reminder', 'triage_issue'];
export const ANNOTATION_NOTE_MAX = 200;
/** 备注的常用写法（TD-1 10.2：忽略的原因），只作输入建议。 */
export const NOTE_SUGGESTIONS = ['self_handled', 'chitchat', 'notice', 'unrelated'];

export const STATUS_FILTER_OPTIONS = [
  ['', tx('s.triage-debug.triageDebugModel.1')],
  ['applied', tx('s.triage-debug.triageDebugModel.2')],
  ['invalid', tx('s.triage-debug.triageDebugModel.3')],
  ['skipped', tx('s.triage-debug.triageDebugModel.4')],
  ['failed', tx('s.triage-debug.triageDebugModel.5')],
  ['running', tx('s.triage-debug.triageDebugModel.6')],
];
export const ANNOTATED_FILTER_OPTIONS = [
  ['', tx('s.triage-debug.triageDebugModel.7')],
  ['0', tx('s.triage-debug.triageDebugModel.8')],
  ['1', tx('s.triage-debug.triageDebugModel.9')],
];
export const DEFAULT_FILTERS = { chatId: '', status: '', annotated: '' };

/** run 状态 → status-dot / Fact 色（spec 5.5）。 */
const RUN_STATUS_VIEWS = {
  running: { label: 'RUNNING', tone: 'running' },
  applied: { label: 'APPLIED', tone: 'success' },
  invalid: { label: 'INVALID', tone: 'error' },
  skipped: { label: 'SKIPPED', tone: 'muted' },
  failed: { label: 'FAILED', tone: 'error' },
};
const TRIGGER_LABELS = { quiet_window: 'QUIET WINDOW', max_wait: 'MAX WAIT', manual: 'MANUAL', pace: 'JEV PACE', replay: 'REPLAY' };
const VALIDATION_VIEWS = {
  passed: { label: 'PASSED', text: tx('s.triage-debug.triageDebugModel.10'), tone: 'success' },
  invalid: { label: 'INVALID', text: tx('s.triage-debug.triageDebugModel.11'), tone: 'error' },
  skipped: { label: 'SKIPPED', text: tx('s.triage-debug.triageDebugModel.12'), tone: 'muted' },
  failed: { label: 'FAILED', text: tx('s.triage-debug.triageDebugModel.13'), tone: 'error' },
  running: { label: 'RUNNING', text: tx('s.triage-debug.triageDebugModel.14'), tone: 'running' },
};

export function runStatusView(status) {
  return RUN_STATUS_VIEWS[status] || { label: String(status || 'UNKNOWN').toUpperCase(), tone: 'muted' };
}

export function triggerLabel(trigger) {
  return TRIGGER_LABELS[trigger] || String(trigger || '').toUpperCase();
}

export function validationView(validation) {
  return VALIDATION_VIEWS[validation] || { label: String(validation || '').toUpperCase(), text: '', tone: 'muted' };
}

export function runChatTitle(run) {
  const chat = run?.chat || {};
  return chat.label || chat.chat_key || tx('s.triage-debug.triageDebugModel.15', { value: chat.id ?? '' }).trim();
}

export function tokenText(run) {
  const input = Number(run?.input_tokens) || 0;
  const output = Number(run?.output_tokens) || 0;
  return `${input} / ${output}`;
}

/** 列表元数据行：触发方式 · 消息数 · token。 */
export function runMeta(run) {
  const parts = [triggerLabel(run?.trigger)];
  const count = Number(run?.message_count) || 0;
  if (count > 0) parts.push(`${count} MSG`);
  parts.push(`${(Number(run?.input_tokens) || 0) + (Number(run?.output_tokens) || 0)} TOK`);
  return parts.join(' · ');
}

/** 详情头部 Fact Strip（spec 5.6）。 */
export function runFacts(run, input, formatTime = value => value) {
  if (!run) return [];
  const status = runStatusView(run.status);
  const facts = [
    { key: 'status', label: 'STATUS', value: status.label, tone: status.tone },
    { key: 'trigger', label: 'TRIGGER', value: triggerLabel(run.trigger) },
    { key: 'model', label: 'MODEL', value: run.model || '—' },
    { key: 'tokens', label: 'TOKENS IN / OUT', value: tokenText(run) },
  ];
  if (input?.token_budget) facts.push({ key: 'budget', label: 'CONTEXT / BUDGET', value: `${Number(input.tokens?.total) || 0} / ${input.token_budget}` });
  facts.push({ key: 'at', label: 'AT', value: formatTime(run.created_at) });
  return facts;
}

/** 上下文快照里的消息：段内（要被结论覆盖）与上文分开标记。 */
export function snapshotMessages(input) {
  return (input?.messages || []).map(item => ({
    ...item,
    role: item.to_triage ? 'SEGMENT' : 'CONTEXT',
  }));
}

/** 上下文被裁剪的说明（TD-1 6.1）。 */
export function trimmedNotes(input) {
  const trimmed = input?.trimmed;
  if (!trimmed) return [];
  const notes = [];
  if (Number(trimmed.prior_messages) > 0) notes.push(tx('s.triage-debug.triageDebugModel.16', { prior_messages: trimmed.prior_messages }));
  if (Number(trimmed.memory_items) > 0) notes.push(tx('s.triage-debug.triageDebugModel.17', { memory_items: trimmed.memory_items }));
  if (Array.isArray(trimmed.truncated_blocks) && trimmed.truncated_blocks.length > 0) notes.push(tx('s.triage-debug.triageDebugModel.18', { value: trimmed.truncated_blocks.join(', ') }));
  if (trimmed.over_budget) notes.push(tx('s.triage-debug.triageDebugModel.19'));
  return notes;
}

export function prettyJson(value) {
  if (value === null || value === undefined) return '';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

// ---- 标注表单 ----

/** 打开表单时的草稿：已有标注则沿用，否则空。 */
export function annotationDraft(annotation) {
  return {
    expected_conclusion: annotation?.expected_conclusion || '',
    expected_project: annotation?.expected_project || '',
    note: annotation?.note || '',
  };
}

/**
 * 期望结论选项：玄武判断出的那个禁用（标的就是"判断错了"）。
 * 例外：玄武判为 triage_issue 时仍可选它，用来只纠正项目（TD-1 10.3 的"项目归属错误"）。
 */
export function conclusionOptions(predicted) {
  return ANNOTATION_CONCLUSIONS.map(value => ({
    value,
    label: `${conclusionView(value).text} · ${value}`,
    predicted: value === predicted,
    disabled: value === predicted && value !== 'triage_issue',
  }));
}

/** 改期望结论：不是 triage_issue 时清空项目（项目只对 issue 有意义）。 */
export function changeDraftConclusion(draft, conclusion) {
  return { ...draft, expected_conclusion: conclusion, expected_project: conclusion === 'triage_issue' ? draft.expected_project : '' };
}

/**
 * 表单校验，与后端规则一致：
 * - 期望结论必填，且是六种之一；
 * - 不能与玄武的判断相同（判断没错不用标）；玄武判为 triage_issue 时可再选 triage_issue，但项目必须与玄武选的不同；
 * - triage_issue 必须选项目，且项目在列表里；其他结论不带项目；
 * - 备注 ≤ 200 字。
 * 返回 { errors: { field: message }, payload }，errors 为空才可提交。
 */
export function validateAnnotation(draft, { predicted = '', predictedProjects = [], projects = [] } = {}) {
  const errors = {};
  const conclusion = String(draft?.expected_conclusion || '');
  const project = String(draft?.expected_project || '').trim();
  const note = String(draft?.note || '').trim();
  if (conclusion === '') errors.expected_conclusion = tx('s.triage-debug.triageDebugModel.20');
  else if (!ANNOTATION_CONCLUSIONS.includes(conclusion)) errors.expected_conclusion = tx('s.triage-debug.triageDebugModel.21');
  else if (conclusion === predicted && conclusion !== 'triage_issue') errors.expected_conclusion = tx('s.triage-debug.triageDebugModel.22');
  if (conclusion === 'triage_issue') {
    if (project === '') errors.expected_project = tx('s.triage-debug.triageDebugModel.23');
    else if (projects.length > 0 && !projects.some(item => item.id === project)) errors.expected_project = tx('s.triage-debug.triageDebugModel.24');
    else if (predicted === 'triage_issue' && predictedProjects.includes(project)) errors.expected_project = tx('s.triage-debug.triageDebugModel.25');
  }
  if (note.length > ANNOTATION_NOTE_MAX) errors.note = tx('s.triage-debug.triageDebugModel.26', { ANNOTATION_NOTE_MAX, noteLength: note.length });
  const payload = { expected_conclusion: conclusion, expected_project: conclusion === 'triage_issue' ? project : '', note };
  return { errors, payload, valid: Object.keys(errors).length === 0 };
}

export function annotationSummary(annotation) {
  if (!annotation) return '';
  const expected = conclusionView(annotation.expected_conclusion);
  const predicted = annotation.predicted_conclusion ? conclusionView(annotation.predicted_conclusion).text : tx('s.triage-debug.triageDebugModel.27');
  if (annotation.predicted_conclusion === annotation.expected_conclusion) return tx('s.triage-debug.triageDebugModel.28', { expected_project: annotation.expected_project });
  return tx('s.triage-debug.triageDebugModel.29', { predicted, text: expected.text });
}

/** 导出：TD-1 标注集（labels.jsonl）每行一段。 */
export function labelsJsonl(exported) {
  const labels = Array.isArray(exported?.labels) ? exported.labels : [];
  return labels.map(label => JSON.stringify({
    segment_id: label.segment_id, conclusion: label.conclusion, project: label.project || '', note: label.note || '', event_ids: label.event_ids || [],
  })).join('\n') + (labels.length ? '\n' : '');
}

/** 列表里替换一个 run 的标注（保存 / 撤销后不必重新拉列表）。 */
export function replaceRunAnnotation(runs, runId, annotation) {
  return (runs || []).map(run => run.id === runId ? { ...run, annotation: annotation || null } : run);
}

export function filtersQuery(filters) {
  return { chatId: filters?.chatId || '', status: filters?.status || '', annotated: filters?.annotated || '' };
}
