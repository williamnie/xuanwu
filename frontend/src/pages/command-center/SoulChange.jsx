import './SoulChange.css';
import { tx } from '../../i18n/tx.js';

export default function SoulChange({ change }) {
  if (!change) return null;
  return <section className="soul-change" aria-label={tx('s.command-center.SoulChange.1')}>
    <div className="detail">{tx('s.command-center.SoulChange.2')}{change.reason}</div>
    <div className="detail">{tx('s.command-center.SoulChange.3')}</div>
    {change.before === null ? <div className="detail">{tx('s.command-center.SoulChange.4')}</div> : null}
    <pre className="attention-card-diagnostic">{change.before === null ? change.after : change.lines.map((line, index) =>
      <span className="soul-change-line" key={index}>{`${line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '} ${line.text}\n`}</span>
    )}</pre>
  </section>;
}
