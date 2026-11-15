import './SoulChange.css';

export default function SoulChange({ change }) {
  if (!change) return null;
  return <section className="soul-change" aria-label="Soul 修改对比">
    <div className="detail">修改理由：{change.reason}</div>
    <div className="detail">− 删除行 · + 新增行</div>
    {change.before === null ? <div className="detail">旧版本内容不可用，请核对新内容后再决定。</div> : null}
    <pre className="attention-card-diagnostic">{change.before === null ? change.after : change.lines.map((line, index) =>
      <span className="soul-change-line" key={index}>{`${line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '} ${line.text}\n`}</span>
    )}</pre>
  </section>;
}
