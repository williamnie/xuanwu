import { useState } from 'react';
import { inputToValue, valueToInput } from '../assistant/projectProfileModel.js';
import { fieldKind, fieldLabel, introOf, recentLine, suggestionLine } from './circleModel.js';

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
        : <p className="circle-intro-summary muted">{project.drafted_at ? '我还说不清它是做什么的。' : '我还没给它写介绍。'}</p>}
      {intro.rows.length ? (
        <dl className="circle-intro-rows">
          {intro.rows.map(row => (
            <div key={row.id}><dt>{row.label}</dt><dd><Guess on={row.guessed}>{row.lines.join('；')}</Guess></dd></div>
          ))}
          {project.recent?.length ? <div><dt>最近的事</dt><dd>{project.recent.map(recentLine).join('；')}</dd></div> : null}
        </dl>
      ) : null}
      {suggestions.map(({ id, line }) => (
        <div className="circle-intro-ask" key={id}>
          <span>{line}</span>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onSuggestion(id, 'accept')} type="button">用这个</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => onSuggestion(id, 'dismiss')} type="button">不用</button>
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
          <p className="circle-note">没改的那几处会当作"对"确认下来。环境写成"名称 | 地址 | 怎么部署"，人写成"名字 | 做什么"，一行一个。</p>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setEditing(null)} type="button">算了</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={save} type="button">保存</button>
          </div>
        </div>
      ) : guessed.length ? (
        <div className="circle-intro-ask">
          <span>有 {guessed.length} 处是我猜的（虚线标出），对吗？</span>
          <div className="circle-actions">
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onConfirmAll} type="button">都对</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={startEdit} type="button">有不对的，改一下</button>
          </div>
        </div>
      ) : null}
      <p className="circle-note">
        {project.drafted_at ? '这些是我从仓库、Codex / Claude 的记忆和消息里整理的。' : ''}
        {project.local ? <button className="circle-link" disabled={Boolean(busy)} onClick={onRedraft} type="button">{busy === 'draft' ? '正在重新整理…' : project.drafted_at ? '让我重新整理一遍' : '让我写一份'}</button> : '仓库在远程节点，我读不到内容。'}
      </p>
    </article>
  );
}

function Guess({ children, on }) {
  return on ? <span className="circle-guess" title="Pi 猜的，还没经你确认">{children}</span> : children;
}
