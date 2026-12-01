import { useState } from 'react';
import { inputToValue, valueToInput } from '../assistant/projectProfileModel.js';
import { fieldKind, fieldLabel, introOf, recentLine, suggestionLine } from './circleModel.js';
import { tx } from '../../i18n/tx.js';

// 一个项目读起来是一段介绍；Pi 猜的部分虚线下划线，底部一句"有 N 处是我猜的，对吗？"。
// 改动只在"有不对的"时出现，且只列猜的那几处（名片字段状态机：你改过的锁定，Pi 只能提建议）。
export default function ProjectIntro({ busy, onConfirmAll, onEdit, onRedraft, onSuggestion, project }) {
  const intro = introOf(project);
  const [editing, setEditing] = useState(null);
  const suggestions = (project.suggestions || []).map(id => ({ id, line: suggestionLine(project, id) }));
  const guessed = project.guessed || [];
  const startEdit = () => setEditing(Object.fromEntries(guessed.map(id => [id, valueToInput(fieldKind(id), project.fields[id]?.value)])));
  const save = async () => {
    const changed = guessed.filter(id => editing[id] !== valueToInput(fieldKind(id), project.fields[id]?.value));
    await onEdit(changed.map(id => ({ id, value: inputToValue(fieldKind(id), editing[id]) })), guessed.filter(id => !changed.includes(id)));
    setEditing(null);
  };

  return (
    <article className="circle-intro" aria-labelledby={`circle-intro-${project.project_id}`}>
      <h3 id={`circle-intro-${project.project_id}`}>{project.name}</h3>
      {intro.summary ? <p className="circle-intro-summary"><Guess on={intro.summaryGuessed}>{intro.summary}</Guess></p>
        : <p className="circle-intro-summary muted">{project.drafted_at ? tx('s.circle.ProjectIntro.1') : tx('s.circle.ProjectIntro.2')}</p>}
      {intro.rows.length ? (
        <dl className="circle-intro-rows">
          {intro.rows.map(row => (
            <div key={row.id}><dt>{row.label}</dt><dd><Guess on={row.guessed}>{row.lines.join(tx('s.circle.ProjectIntro.3'))}</Guess></dd></div>
          ))}
          {project.recent?.length ? <div><dt>{tx('s.circle.ProjectIntro.4')}</dt><dd>{project.recent.map(recentLine).join(tx('s.circle.ProjectIntro.3'))}</dd></div> : null}
        </dl>
      ) : null}
      {suggestions.map(({ id, line }) => (
        <div className="circle-intro-ask" key={id}>
          <span>{line}</span>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onSuggestion(id, 'accept')} type="button">{tx('s.circle.ProjectIntro.5')}</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onSuggestion(id, 'dismiss')} type="button">{tx('s.circle.ProjectIntro.6')}</button>
          </div>
        </div>
      ))}
      {editing ? (
        <div className="circle-intro-edit">
          {guessed.map(id => (
            <label key={id}>
              <span className="ds-mono-label">{fieldLabel(id)}</span>
              <textarea className="form-control" onChange={event => setEditing(current => ({ ...current, [id]: event.target.value }))} rows={fieldKind(id) === 'text' ? 2 : 3} value={editing[id]} />
            </label>
          ))}
          <p className="circle-note">{tx('s.circle.ProjectIntro.7')}</p>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setEditing(null)} type="button">{tx('s.circle.ProjectIntro.8')}</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={save} type="button">{tx('s.circle.ProjectIntro.9')}</button>
          </div>
        </div>
      ) : guessed.length ? (
        <div className="circle-intro-ask">
          <span>{tx('s.circle.ProjectIntro.10')} {guessed.length} {tx('s.circle.ProjectIntro.11')}</span>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onConfirmAll} type="button">{tx('s.circle.ProjectIntro.12')}</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={startEdit} type="button">{tx('s.circle.ProjectIntro.13')}</button>
          </div>
        </div>
      ) : null}
      <p className="circle-note">
        {project.drafted_at ? tx('s.circle.ProjectIntro.14') : ''}
        {project.local ? <button className="circle-link" disabled={Boolean(busy)} onClick={onRedraft} type="button">{busy === 'draft' ? tx('s.circle.ProjectIntro.15') : project.drafted_at ? tx('s.circle.ProjectIntro.16') : tx('s.circle.ProjectIntro.17')}</button> : tx('s.circle.ProjectIntro.18')}
      </p>
    </article>
  );
}

function Guess({ children, on }) {
  return on ? <span className="circle-guess" title={tx('s.circle.ProjectIntro.19')}>{children}</span> : children;
}
