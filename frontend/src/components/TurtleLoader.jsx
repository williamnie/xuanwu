import { BRAND_STATES } from './brandState.js';
import { turtleAssetForState } from './brandAssets.js';
import './TurtleLoader.css';
import { tx } from '../i18n/tx.js';

export default function TurtleLoader({
  className = '',
  compact = false,
  label = tx('s.components.TurtleLoader.1'),
}) {
  const classes = ['turtle-loader', compact ? 'compact' : '', className]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} role="status" aria-live="polite" aria-atomic="true">
      <div className="turtle-loader-track" aria-hidden="true">
        <span className="turtle-loader-runner">
          <img
            alt=""
            className="turtle-loader-image"
            draggable="false"
            src={turtleAssetForState(BRAND_STATES.running)}
          />
        </span>
      </div>
      <span className="turtle-loader-label">{label}</span>
    </div>
  );
}

export function PanelLoader({ className = '', label = tx('s.components.TurtleLoader.2') }) {
  return (
    <div className={['panel-loading-state', className].filter(Boolean).join(' ')}>
      <TurtleLoader compact label={label} />
    </div>
  );
}
