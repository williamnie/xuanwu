import { projectOptionLabel } from '../utils/projectOptionLabel.js';
import { useProjectNodes } from '../store/useProjectNodes.js';
import { selectProjects, useDataStore } from '../store/dataStore.js';
import { parseTelegramProjectMappings, serializeTelegramProjectMappings } from './telegramProjectMappings.js';
import { tx } from '../i18n/tx.js';

export default function TelegramProjectMappings({ onChange, value }) {
  const projects = useDataStore(selectProjects);
  return <TelegramProjectMappingsView onChange={onChange} projects={projects} value={value} />;
}

export function TelegramProjectMappingsView({ onChange, projects, value }) {
  const nodesById = useProjectNodes();
  const rows = parseTelegramProjectMappings(value);
  const updateRows = next => onChange(serializeTelegramProjectMappings(next));
  const update = (index, patch) => updateRows(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  return (
    <div className="telegram-project-mappings">
      <h3 className="settings-subsection-title">{tx('s.TelegramProjectMappings.1')}</h3>
      <p className="feishu-settings__hint-copy">{tx('s.TelegramProjectMappings.2')}</p>
      {rows.map((row, index) => (
        <div className="telegram-project-mapping" key={index}>
          <label className="form-group feishu-settings__field"><span className="ds-mono-label">{tx('s.TelegramProjectMappings.3')}</span>
            <input className="form-control" required value={row.source} placeholder="chat:-100123" onChange={event => update(index, { source: event.target.value })} />
          </label>
          <label className="form-group feishu-settings__field"><span className="ds-mono-label">{tx('s.TelegramProjectMappings.4')}</span>
            <select className="form-control" required value={row.projectId} onChange={event => update(index, { projectId: event.target.value })}>
              <option value="">{tx('s.TelegramProjectMappings.5')}</option>
              {row.projectId && !projects.some(project => project.id === row.projectId) && <option value={row.projectId}>{row.projectId} · {tx('s.TelegramProjectMappings.6')}</option>}
              {projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)} · {project.id}</option>)}
            </select>
          </label>
          <button className="btn btn-secondary" type="button" onClick={() => updateRows(rows.filter((_, i) => i !== index))}>{tx('s.TelegramProjectMappings.7')}</button>
        </div>
      ))}
      <div><button className="btn btn-secondary" type="button" onClick={() => updateRows([...rows, { source: 'chat:', projectId: '' }])}>{tx('s.TelegramProjectMappings.8')}</button></div>
    </div>
  );
}
