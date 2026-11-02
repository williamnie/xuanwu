import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { nodesApi } from '../api/nodes.js';
import {
  herdrDiagnostics,
  herdrUnavailableNotice,
  nativeTerminalRows,
  remoteNativeTerminalNotice,
  HERDR_ATTACH_COMMAND,
  HERDR_INSTALL_URL,
  NO_TERMINAL_TEXT,
} from './nativeTerminalModel.js';
import { ClaudeModeSelector } from './ClaudeModeSelector.jsx';
import './NativeTerminalDetails.css';

/** 远程节点的 Claude：在页面切换运行方式（中心转发给节点，节点空闲时立即生效），herdr 模式下列出终端。 */
export function RemoteClaudeControls({ mode, nodeId, nodeName, onChanged, online, reason }) {
  return (
    <>
      <ClaudeModeSelector
        busy={!online}
        currentMode={mode}
        onSaved={onChanged}
        save={next => nodesApi.setClaudeMode(nodeId, next)}
        scope={`节点 ${nodeName} `}
      />
      {mode === 'herdr' && reason ? <HerdrUnavailable reason={reason} /> : null}
      {mode === 'herdr' && !reason ? <RemoteHerdrDetails machine={`节点 ${nodeName}`} nodeId={nodeId} online={online} /> : null}
    </>
  );
}

/** 本机 herdr 模式：依赖状态 + 当前由本服务持有的终端；不可用时以警告提示原因与处理步骤。 */
export function LocalHerdrDetails({ runtime }) {
  const unavailable = runtime?.ready === false;
  return (
    <>
      {unavailable ? <HerdrUnavailable reason={runtime?.reason || 'herdr 原生终端暂不可用'} /> : null}
      <dl className="code-agent-diagnostics" aria-label="Claude herdr diagnostics">
        {herdrDiagnostics(runtime).map(([label, value, tone]) => (
          <div key={label}><dt>{label}</dt><dd className={tone === 'warn' ? 'native-terminal-warn' : undefined}>{value}</dd></div>
        ))}
      </dl>
      {unavailable ? null : <NativeTerminalRows machine="本机（玄武服务所在机器）" sessions={runtime?.native_terminal?.sessions} />}
    </>
  );
}

/** 远程节点 herdr 模式：hello 只在连接时上报，终端清单向节点现查。 */
function RemoteHerdrDetails({ machine, nodeId, online }) {
  const [view, setView] = useState(null);
  useEffect(() => {
    if (!online) { setView({ online: false }); return undefined; }
    let cancelled = false;
    nodesApi.nativeTerminals(nodeId)
      .then(result => { if (!cancelled) setView(result || {}); })
      .catch(error => { if (!cancelled) setView({ error: error.message || '请求失败' }); });
    return () => { cancelled = true; };
  }, [nodeId, online]);
  if (!view) return <div className="native-terminal-empty"><span className="ds-mono-label">Terminals</span><span>正在读取原生终端…</span></div>;
  const notice = remoteNativeTerminalNotice(view);
  if (notice?.tone === 'warn') return <div className="native-terminal-notice" role="status"><AlertTriangle size={14} /><span>{notice.text}</span></div>;
  return <NativeTerminalRows machine={machine} sessions={view.terminals} />;
}

function HerdrUnavailable({ reason }) {
  const notice = herdrUnavailableNotice(reason);
  if (!notice) return null;
  return (
    <div className="native-terminal-notice" role="alert">
      <AlertTriangle size={14} />
      <div className="native-terminal-notice-body">
        <strong>herdr 原生终端暂不可用</strong>
        <span>{notice.cause}</span>
        <ol>
          {notice.steps.map(step => <li key={step}>{step}</li>)}
        </ol>
        <a href={HERDR_INSTALL_URL} rel="noreferrer" target="_blank">herdr 安装说明</a>
      </div>
    </div>
  );
}

function NativeTerminalRows({ machine, sessions }) {
  const rows = nativeTerminalRows(sessions);
  if (rows.length === 0) {
    return <div className="native-terminal-empty"><span className="ds-mono-label">Terminals</span><span>{NO_TERMINAL_TEXT}</span></div>;
  }
  return (
    <>
      {rows.map(row => (
        <dl className="code-agent-diagnostics" key={row.key} aria-label={`herdr pane ${row.pane}`}>
          <div><dt>Pane</dt><dd><code>{row.pane}</code></dd></div>
          <div><dt>目录</dt><dd title={row.cwd}>{row.directory}</dd></div>
          <div><dt>状态</dt><dd>{row.state}</dd></div>
        </dl>
      ))}
      <p className="native-terminal-attach">
        人工接手：在{machine}的终端里运行 <code>{HERDR_ATTACH_COMMAND}</code>，会打开 herdr 界面，看到并直接操作这些 Claude 终端。不要另起进程 resume 同一会话。
      </p>
    </>
  );
}
