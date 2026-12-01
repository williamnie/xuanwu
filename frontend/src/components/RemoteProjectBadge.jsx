import './RemoteProjectBadge.css';
import { tx } from '../i18n/tx.js';

export default function RemoteProjectBadge({ project, nodesById }) {
  if (!project?.node_id) return null;
  const node = nodesById?.get(project.node_id);
  const location = `${node?.name || project.node_id}:${project.node_path || ''}`;
  return (
    <span className="project-card-remote ds-mono-label" title={tx('s.components.RemoteProjectBadge.1', { location })}>
      <span className="status-dot" aria-hidden="true" />{tx('s.components.RemoteProjectBadge.2')}</span>
  );
}
