// Claude herdr 原生终端的展示模型：Code Agent 面板（本机 / 远程节点）与会话页共用。

export const HERDR_TAKEOVER_HINT = '在执行节点运行 herdr session attach xuanwu 可接手对应 pane；不要另起进程 resume 同一会话。';

export function isHerdrRuntime(runtime) {
  return runtime?.mode === 'herdr' || runtime?.native_terminal?.mode === 'herdr';
}

/** 本机 herdr 模式的依赖与持久化状态。 */
export function herdrDiagnostics(runtime) {
  const sessions = Array.isArray(runtime?.native_terminal?.sessions) ? runtime.native_terminal.sessions : [];
  return [
    ['模式', 'herdr 原生终端'],
    ['herdr', runtime?.version || (runtime?.ready ? '已就绪' : '不可用')],
    ['登录', runtime?.auth_configured ? '本地 CLI 已登录' : '未确认'],
    ['重启接回', runtime?.native_terminal?.persistent ? '已启用' : '未启用'],
    ['终端', `${sessions.length} 个`],
  ];
}

/** 终端列表行：pane、目录与状态；重启后接回的终端单独标注。 */
export function nativeTerminalRows(sessions) {
  return (Array.isArray(sessions) ? sessions : [])
    .filter(session => session?.session_id)
    .map(session => ({
      key: `${session.provider_id || 'claude'}:${session.session_id}`,
      sessionId: session.session_id,
      pane: session.pane_id || '未知',
      directory: compactDirectory(session.cwd),
      cwd: session.cwd || '',
      state: [session.busy ? '运行中' : '空闲', session.adopted ? '重启后接回' : ''].filter(Boolean).join(' · '),
    }));
}

/** 远程节点原生终端接口的结果说明：离线、旧版本、读取失败都显式展示。 */
export function remoteNativeTerminalNotice(view) {
  if (!view) return '';
  if (view.error) return `读取原生终端失败：${view.error}`;
  if (view.online === false) return '节点离线，无法读取原生终端';
  if (Array.isArray(view.unsupported) && view.unsupported.length > 0) return '节点版本过旧，升级 xuanwu node 后可查看原生终端';
  if (Array.isArray(view.errors) && view.errors.length > 0) return `读取原生终端失败：${view.errors[0].error}`;
  if (!Array.isArray(view.terminals) || view.terminals.length === 0) return '当前没有运行中的原生终端';
  return '';
}

/** 会话详情中的原生终端信息；会话未由当前服务持有时 pane 为空。 */
export function sessionNativeTerminal(session) {
  const native = session?.native_terminal;
  if (native?.mode !== 'herdr') return null;
  return {
    pane: native.pane_id || '',
    adopted: native.adopted === true,
    live: Boolean(native.pane_id),
    hint: native.pane_id ? HERDR_TAKEOVER_HINT : '终端已关闭；在玄武继续时会以 --resume 新开 herdr pane。',
  };
}

/** herdr 会话仍在原生终端运行时另起 resume 会双写同一历史：不导出命令，只提示去 pane 接手。 */
export function herdrResumeNote(session) {
  const native = session?.native_terminal;
  if (native?.mode !== 'herdr') return '';
  return native.pane_id
    ? `Claude 正在 herdr pane ${native.pane_id} 中运行：在执行节点打开该 pane 接手，或在玄武继续；不要另起 resume 进程。`
    : '在玄武继续即可，系统会以 --resume 新开 herdr pane；不导出命令以免与原生终端双写。';
}

function compactDirectory(path = '') {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return '未知';
  return parts.length <= 2 ? parts.join('/') : `…/${parts.slice(-2).join('/')}`;
}
