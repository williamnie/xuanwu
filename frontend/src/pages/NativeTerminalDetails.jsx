import { useEffect, useState } from 'react';
import { AlertTriangle, Download, Loader2 } from 'lucide-react';
import { invalidateSharedRead } from '../api/base.js';
import { nodesApi } from '../api/nodes.js';
import { systemApi } from '../api/system.js';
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
import { useToolInstall } from './useToolInstall.js';
import './NativeTerminalDetails.css';
import { tx } from '../i18n/tx.js';

/** 远程节点的 Claude：在页面切换运行方式（中心转发给节点，节点空闲时立即生效），herdr 模式下列出终端。 */
export function RemoteClaudeControls({ mode, nodeId, nodeName, onChanged, online, reason }) {
  return (
    <>
      <ClaudeModeSelector
        busy={!online}
        currentMode={mode}
        onSaved={onChanged}
        save={next => nodesApi.setClaudeMode(nodeId, next)}
        scope={tx('s.NativeTerminalDetails.1', { nodeName })}
      />
      {mode === 'herdr' && reason ? <HerdrUnavailable nodeId={online ? nodeId : ''} offline={!online} onChanged={onChanged} reason={reason} /> : null}
      {mode === 'herdr' && !reason ? <RemoteHerdrDetails machine={tx('s.NativeTerminalDetails.2', { nodeName })} nodeId={nodeId} online={online} /> : null}
    </>
  );
}

/** 本机 herdr 模式：依赖状态 + 当前由本服务持有的终端；不可用时以警告提示原因与处理步骤。 */
export function LocalHerdrDetails({ onChanged, runtime }) {
  const unavailable = runtime?.ready === false;
  return (
    <>
      {unavailable ? <HerdrUnavailable onChanged={onChanged} reason={runtime?.reason || tx('s.NativeTerminalDetails.3')} /> : null}
      <dl className="code-agent-diagnostics" aria-label="Claude herdr diagnostics">
        {herdrDiagnostics(runtime).map(([label, value, tone]) => (
          <div key={label}><dt>{label}</dt><dd className={tone === 'warn' ? 'native-terminal-warn' : undefined}>{value}</dd></div>
        ))}
      </dl>
      {unavailable ? null : <NativeTerminalRows machine={tx('s.NativeTerminalDetails.4')} sessions={runtime?.native_terminal?.sessions} />}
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
      .catch(error => { if (!cancelled) setView({ error: error.message || tx('s.NativeTerminalDetails.5') }); });
    return () => { cancelled = true; };
  }, [nodeId, online]);
  if (!view) return <div className="native-terminal-empty"><span className="ds-mono-label">Terminals</span><span>{tx('s.NativeTerminalDetails.6')}</span></div>;
  const notice = remoteNativeTerminalNotice(view);
  if (notice?.tone === 'warn') return <div className="native-terminal-notice" role="status"><AlertTriangle size={14} /><span>{notice.text}</span></div>;
  return <NativeTerminalRows machine={machine} sessions={view.terminals} />;
}

/** nodeId 为空表示本机。能一键解决（没装或自己装的旧版）时给「安装 herdr」，其余原因仍按步骤处理。 */
function HerdrUnavailable({ nodeId = '', offline = false, onChanged, reason }) {
  const [needed, setNeeded] = useState(false);
  const { install, installing, installError, run, setInstall } = useToolInstall({
    start: async () => (await (nodeId ? nodesApi.startHerdrInstall(nodeId) : systemApi.startHerdrInstall()))?.install,
    read: async () => (await (nodeId ? nodesApi.herdrInstall(nodeId) : systemApi.herdrInstall()))?.install,
    onInstalled: () => {
      setNeeded(false);
      // 节点列表有短期共享读取，装好后要读到重新握手后的状态。
      invalidateSharedRead('/api/nodes');
      onChanged?.();
    },
  });
  useEffect(() => {
    if (offline) return undefined;
    let cancelled = false;
    // 旧版节点没有这个接口：不出按钮，照旧按步骤手动装。
    (nodeId ? nodesApi.herdrInstall(nodeId) : systemApi.herdrInstall())
      .then(status => {
        if (cancelled) return;
        setNeeded(status?.needed === true);
        if (status?.install?.state === 'running') setInstall(status.install);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [nodeId, offline, reason, setInstall]);
  const notice = herdrUnavailableNotice(reason, { installable: needed });
  if (!notice) return null;
  return (
    <div className="native-terminal-notice" role="alert">
      <AlertTriangle size={14} />
      <div className="native-terminal-notice-body">
        <strong>{tx('s.NativeTerminalDetails.3')}</strong>
        <span>{notice.cause}</span>
        <ol>
          {notice.steps.map(step => <li key={step}>{step}</li>)}
        </ol>
        {needed || installing ? (
          <button className="btn btn-secondary native-terminal-install" disabled={installing} onClick={() => run('herdr')} type="button">
            {installing ? <Loader2 className="spin-animation" size={14} /> : <Download size={14} />}{installing ? tx('s.NativeTerminalDetails.13') : tx('s.NativeTerminalDetails.14')}
          </button>
        ) : null}
        {install ? <pre className="native-terminal-output">{install.output}</pre> : null}
        {installError || install?.state === 'failed' ? <span role="alert">{installError || tx('s.NativeTerminalDetails.15')}</span> : null}
        <a href={HERDR_INSTALL_URL} rel="noreferrer" target="_blank">{tx('s.NativeTerminalDetails.7')}</a>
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
          <div><dt>{tx('s.NativeTerminalDetails.8')}</dt><dd title={row.cwd}>{row.directory}</dd></div>
          <div><dt>{tx('s.NativeTerminalDetails.9')}</dt><dd>{row.state}</dd></div>
        </dl>
      ))}
      <p className="native-terminal-attach">{tx('s.NativeTerminalDetails.10')}{machine}{tx('s.NativeTerminalDetails.11')} <code>{HERDR_ATTACH_COMMAND}</code>{tx('s.NativeTerminalDetails.12')}</p>
    </>
  );
}
