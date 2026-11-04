import { useEffect, useState } from 'react';
import { Flag, Save, Trash2, X } from 'lucide-react';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import {
  ANNOTATION_NOTE_MAX, NOTE_SUGGESTIONS, annotationDraft, annotationSummary, changeDraftConclusion, conclusionOptions,
  conclusionView, validateAnnotation,
} from './triageDebugModel.js';

// TD-5 第 7 节：在一次分拣上标"判断错了"及期望结论（写入 TD-1 标注集）。
// 校验先在前端做一遍（与后端同一套规则），后端仍会再校验；按钮全部 secondary（同一交互层不放主色实底）。
export default function TriageAnnotationForm({ run, projects = [], busy = '', onSave, onRemove }) {
  const nodesById = useProjectNodes();
  const annotation = run?.annotation || null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => annotationDraft(annotation));
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');

  useEffect(() => {
    setEditing(false);
    setDraft(annotationDraft(run?.annotation || null));
    setErrors({});
    setServerError('');
  }, [run?.id, run?.annotation]);

  if (!run) return null;
  if (!run.annotatable) {
    return <p className="triage-debug-muted">这次分拣没有落地结论（{run.status}），不能标注。</p>;
  }
  const predicted = run.predicted || '';
  const startEditing = () => { setDraft(annotationDraft(annotation)); setErrors({}); setServerError(''); setEditing(true); };
  const submit = async (event) => {
    event.preventDefault();
    const checked = validateAnnotation(draft, { predicted, predictedProjects: run.predicted_projects || [], projects });
    setErrors(checked.errors);
    if (!checked.valid) return;
    setServerError('');
    try {
      await onSave(checked.payload);
      setEditing(false);
    } catch (error) {
      setServerError(error?.message || '保存标注失败');
    }
  };
  const remove = async () => {
    setServerError('');
    try { await onRemove(); } catch (error) { setServerError(error?.message || '撤销标注失败'); }
  };

  if (!editing) {
    return (
      <div className="triage-annotation" data-state={annotation ? 'annotated' : 'empty'}>
        {annotation ? (
          <div className="triage-annotation-current">
            <span className="triage-debug-pill" data-tone={conclusionView(annotation.expected_conclusion).tone}>
              EXPECTED · {conclusionView(annotation.expected_conclusion).label}
            </span>
            <span>{annotationSummary(annotation)}</span>
            {annotation.expected_project ? <span className="ds-mono-label">PROJECT · {annotation.expected_project}</span> : null}
            {annotation.note ? <span className="triage-debug-muted">备注：{annotation.note}</span> : null}
          </div>
        ) : (
          <p className="triage-debug-muted">玄武这次判为「{conclusionView(predicted).text || '无结论'}」{predictedProjectText(run)}。判断错了就标出你期望的结论（结论对但项目错了，也可只纠正项目），会进入分拣标注集。</p>
        )}
        <div className="triage-annotation-actions">
          <button className="btn btn-secondary" data-action="annotate" disabled={Boolean(busy)} onClick={startEditing} type="button">
            <Flag size={14} />{annotation ? '修改标注' : '判断错了'}
          </button>
          {annotation ? (
            <button className="btn btn-secondary" data-action="remove" disabled={Boolean(busy)} onClick={remove} type="button">
              <Trash2 size={14} />{busy === 'remove' ? '撤销中…' : '撤销标注'}
            </button>
          ) : null}
        </div>
        {serverError ? <div className="settings-inline-error" role="alert">{serverError}</div> : null}
      </div>
    );
  }

  const issue = draft.expected_conclusion === 'triage_issue';
  const noteLength = String(draft.note || '').trim().length;
  return (
    <form className="triage-annotation triage-annotation-form" noValidate onSubmit={submit}>
      <label className="triage-annotation-field">
        <span className="ds-mono-label">EXPECTED CONCLUSION</span>
        <select
          aria-describedby={errors.expected_conclusion ? 'triage-annotation-conclusion-error' : undefined}
          aria-invalid={Boolean(errors.expected_conclusion)}
          className="form-control"
          name="expected_conclusion"
          onChange={event => setDraft(current => changeDraftConclusion(current, event.target.value))}
          value={draft.expected_conclusion}
        >
          <option value="">选择期望结论</option>
          {conclusionOptions(predicted).map(option => (
            <option disabled={option.disabled} key={option.value} value={option.value}>{optionText(option)}</option>
          ))}
        </select>
        {errors.expected_conclusion ? <small className="triage-annotation-error" id="triage-annotation-conclusion-error" role="alert">{errors.expected_conclusion}</small> : null}
      </label>
      <label className="triage-annotation-field">
        <span className="ds-mono-label">PROJECT</span>
        <select
          aria-describedby={errors.expected_project ? 'triage-annotation-project-error' : undefined}
          aria-invalid={Boolean(errors.expected_project)}
          className="form-control"
          disabled={!issue}
          name="expected_project"
          onChange={event => setDraft(current => ({ ...current, expected_project: event.target.value }))}
          value={draft.expected_project}
        >
          <option value="">{issue ? '选择项目' : '只有 triage_issue 需要项目'}</option>
          {projects.map(project => <option value={project.id} key={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}
        </select>
        {errors.expected_project ? <small className="triage-annotation-error" id="triage-annotation-project-error" role="alert">{errors.expected_project}</small> : null}
      </label>
      <label className="triage-annotation-field triage-annotation-note">
        <span className="ds-mono-label">NOTE · {noteLength} / {ANNOTATION_NOTE_MAX}</span>
        <input
          aria-describedby={errors.note ? 'triage-annotation-note-error' : undefined}
          aria-invalid={Boolean(errors.note)}
          className="form-control"
          list="triage-annotation-note-suggestions"
          name="note"
          onChange={event => setDraft(current => ({ ...current, note: event.target.value }))}
          placeholder="可选，比如 self_handled / chitchat / notice"
          value={draft.note}
        />
        <datalist id="triage-annotation-note-suggestions">
          {NOTE_SUGGESTIONS.map(value => <option key={value} value={value} />)}
        </datalist>
        {errors.note ? <small className="triage-annotation-error" id="triage-annotation-note-error" role="alert">{errors.note}</small> : null}
      </label>
      <div className="triage-annotation-actions">
        <button className="btn btn-secondary" data-action="cancel" disabled={Boolean(busy)} onClick={() => setEditing(false)} type="button">
          <X size={14} />取消
        </button>
        <button className="btn btn-secondary" data-action="save" disabled={Boolean(busy)} type="submit">
          <Save size={14} />{busy === 'save' ? '保存中…' : '保存标注'}
        </button>
      </div>
      {serverError ? <div className="settings-inline-error" role="alert">{serverError}</div> : null}
    </form>
  );
}

function optionText(option) {
  if (!option.predicted) return option.label;
  return option.disabled ? `${option.label}（玄武的判断）` : `${option.label}（玄武的判断，可纠正项目）`;
}

function predictedProjectText(run) {
  if (run.predicted !== 'triage_issue') return '';
  const projects = (run.predicted_projects || []).map(id => id || '未归属');
  return projects.length ? `，项目「${projects.join('、')}」` : '';
}
