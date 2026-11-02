import { useEffect, useState } from 'react';
import { nodesApi } from '../api/nodes.js';
import { herdrDiagnostics, nativeTerminalRows, remoteNativeTerminalNotice, HERDR_TAKEOVER_HINT } from './nativeTerminalModel.js';
import { ClaudeModeSelector } from './ClaudeModeSelector.jsx';

/** 远程节点的 Claude：在页面切换运行方式（中心转发给节点，节点空闲时立即生效），herdr 模式下列出终端。 */
export function RemoteClaudeControls({ mode, nodeId, nodeName, onChanged, online }) {
  return (
    <>
      <ClaudeModeSelector
        busy={!online}
        currentMode={mode}
        onSaved={onChanged}
        save={next => nodesApi.setClaudeMode(nodeId, next)}
        scope={`节点 ${nodeName} `}
      />
      {mode === 'herdr' ? <RemoteHerdrDetails nodeId={nodeId} online={online} /> : null}
    </>
  );
}

/** 本机 herdr 模式：依赖状态 + 当前由本服务持有的终端。 */
export function LocalHerdrDetails({ runtime }) {
  return (
    <>
      <dl className="code-agent-diagnostics" aria-label="Claude herdr diagnostics">
        {herdrDiagnostics(runtime).map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <NativeTerminalRows sessions={runtime?.native_terminal?.sessions} empty="当前没有运行中的原生终端" />
    </>
  );
}

/** 远程节点 herdr 模式：hello 只在连接时上报，终端清单向节点现查。 */
export function RemoteHerdrDetails({ nodeId, online }) {
  const [view, setView] = useState(null);
  useEffect(() => {
    if (!online) { setView({ online: false }); return undefined; }
    let cancelled = false;
    nodesApi.nativeTerminals(nodeId)
      .then(result => { if (!cancelled) setView(result || {}); })
      .catch(error => { if (!cancelled) setView({ error: error.message || '请求失败' }); });
    return () => { cancelled = true; };
  }, [nodeId, online]);
  if (!view) return <small>正在读取原生终端…</small>;
  return <NativeTerminalRows sessions={view.terminals} empty={remoteNativeTerminalNotice(view)} />;
}

function NativeTerminalRows({ sessions, empty }) {
  const rows = nativeTerminalRows(sessions);
  if (rows.length === 0) return empty ? <small>{empty}</small> : null;
  return (
    <>
      {rows.map(row => (
        <dl className="code-agent-diagnostics" key={row.key} aria-label={`herdr pane ${row.pane}`}>
          <div><dt>Pane</dt><dd><code>{row.pane}</code></dd></div>
          <div><dt>目录</dt><dd title={row.cwd}>{row.directory}</dd></div>
          <div><dt>状态</dt><dd>{row.state}</dd></div>
        </dl>
      ))}
      <small>{HERDR_TAKEOVER_HINT}</small>
    </>
  );
}
