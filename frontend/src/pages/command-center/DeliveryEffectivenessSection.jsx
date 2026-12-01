import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { useEffect, useState } from 'react';
import { BarChart3, RefreshCw } from 'lucide-react';
import { projectsApi } from '../../api/projects.js';
import { getDeliveryEffectiveness } from '../../api/deliveryEffectiveness.js';
import { RANGE_OPTIONS, effectivenessFacts, diagnosticFacts, currencySubtotal, deliveryRange } from './deliveryEffectivenessModel.js';
import './DeliveryEffectivenessSection.css';
import { tx } from '../../i18n/tx.js';

export default function DeliveryEffectivenessSection() {
  const nodesById = useProjectNodes();
  const [days, setDays] = useState(30);
  const [projectId, setProjectId] = useState('');
  const [reload, setReload] = useState(0);
  const [projects, setProjects] = useState([]);
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const { data, loading, error } = state;
  useEffect(() => {
    let active = true;
    projectsApi.getProjects().then(result => { if (active) setProjects(Array.isArray(result) ? result : result.projects || []); })
      .catch(() => { /* 统计仍可读取；项目选择保留全部项目。 */ });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ ...previous, loading: true, error: '' }));
    getDeliveryEffectiveness({ scope: 'range', project_id: projectId, ...deliveryRange(days) }, { signal: controller.signal }).then(next => {
      if (!controller.signal.aborted) setState({ data: next, loading: false, error: '' });
    }).catch(failure => {
      if (!controller.signal.aborted) setState(previous => ({ ...previous, loading: false, error: failure.message || tx('s.command-center.DeliveryEffectivenessSection.1') }));
    });
    return () => controller.abort();
  }, [days, projectId, reload]);
  const projectName = key => projects.find(project => project.id === key)?.name || key;
  return <section className="delivery-effectiveness" aria-label={tx('s.command-center.DeliveryEffectivenessSection.2')}>
    <header className="delivery-toolbar">
      <nav className="delivery-range" aria-label={tx('s.command-center.DeliveryEffectivenessSection.3')}>
        {RANGE_OPTIONS.map(option => <button aria-pressed={days === option} key={option} onClick={() => setDays(option)} type="button">{tx('s.command-center.DeliveryEffectivenessSection.4')} {option} {tx('s.command-center.DeliveryEffectivenessSection.5')}</button>)}
      </nav>
      <select aria-label={tx('s.command-center.DeliveryEffectivenessSection.6')} value={projectId} onChange={event => setProjectId(event.target.value)}>
        <option value="">{tx('s.command-center.DeliveryEffectivenessSection.7')}</option>{projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name)}</option>)}
      </select>
      <button className="btn btn-secondary" disabled={loading} onClick={() => setReload(value => value + 1)} type="button">
        <RefreshCw className={loading ? 'spin-animation' : ''} size={14} aria-hidden="true" /> {tx('s.command-center.DeliveryEffectivenessSection.8')}</button>
    </header>
    {error ? <p className="delivery-query-error" role="alert">{tx('s.command-center.DeliveryEffectivenessSection.9')}{error}{data ? tx('s.command-center.DeliveryEffectivenessSection.10') : ''}</p> : null}
    {data ? <div className="delivery-results" aria-busy={loading}>
      {data.truncated ? <p className="delivery-note">{tx('s.command-center.DeliveryEffectivenessSection.11')} {data.sample_limit} {tx('s.command-center.DeliveryEffectivenessSection.12')}</p> : null}
      <FactList facts={effectivenessFacts(data)} className="delivery-overview-facts" />
      {!projectId ? <ProjectTable rows={data.by_project} label={projectName} /> : null}
      <details className="delivery-disclosure"><summary>{tx('s.command-center.DeliveryEffectivenessSection.13')}</summary>
        <FactList facts={diagnosticFacts(data)} />
        <p className="delivery-note">{tx('s.command-center.DeliveryEffectivenessSection.14')}</p>
      </details>
    </div> : <div className="delivery-empty"><BarChart3 size={34} aria-hidden="true" /><p>{loading ? tx('s.command-center.DeliveryEffectivenessSection.15') : tx('s.command-center.DeliveryEffectivenessSection.16')}</p></div>}
  </section>;
}

function FactList({ facts, className = '' }) {
  return <dl className={`delivery-facts ${className}`}>{facts.map(fact => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd><small>{fact.detail}</small></div>)}</dl>;
}

function ProjectTable({ rows = [], label }) {
  if (!rows.length) return <p className="delivery-note delivery-table-empty">{tx('s.command-center.DeliveryEffectivenessSection.17')}</p>;
  return <div className="delivery-table-scroll" tabIndex={0} role="region" aria-label={tx('s.command-center.DeliveryEffectivenessSection.18')}><table>
    <thead><tr><th scope="col">{tx('s.command-center.DeliveryEffectivenessSection.6')}</th><th scope="col">{tx('s.command-center.DeliveryEffectivenessSection.19')}</th><th scope="col">{tx('s.command-center.DeliveryEffectivenessSection.20')}</th><th scope="col">{tx('s.command-center.DeliveryEffectivenessSection.21')}</th><th scope="col">{tx('s.command-center.DeliveryEffectivenessSection.22')}</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.key}><th scope="row">{label(row.key)}</th><td>{row.sampled_works}</td><td>{row.delivered_works}</td><td>{row.help_requested_works}</td><td>{currencySubtotal(row.execution_cost)}</td></tr>)}</tbody>
  </table></div>;
}
