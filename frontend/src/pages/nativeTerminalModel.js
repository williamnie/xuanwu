import { tx } from '../i18n/tx.js';
// Claude herdr 原生终端的展示模型：Code Agent 面板（本机 / 远程节点）与会话页共用。

export const HERDR_ATTACH_COMMAND = 'herdr session attach xuanwu';
export const HERDR_INSTALL_URL = 'https://herdr.dev/docs/install/';
const HERDR_HINT_PREFIX = tx('s.nativeTerminalModel.1');

export function isHerdrRuntime(runtime) {
  return runtime?.mode === 'herdr' || runtime?.native_terminal?.mode === 'herdr';
}

/** 本机 herdr 模式的依赖与持久化状态；第三列为提示色（warn 表示需要处理）。 */
export function herdrDiagnostics(runtime) {
  const sessions = Array.isArray(runtime?.native_terminal?.sessions) ? runtime.native_terminal.sessions : [];
  return [
    [tx('s.nativeTerminalModel.2'), tx('s.nativeTerminalModel.3'), ''],
    ['herdr', runtime?.version || (runtime?.ready ? tx('s.nativeTerminalModel.4') : tx('s.nativeTerminalModel.5')), runtime?.version ? '' : 'warn'],
    [tx('s.nativeTerminalModel.6'), runtime?.auth_configured ? tx('s.nativeTerminalModel.7') : tx('s.nativeTerminalModel.8'), runtime?.auth_configured ? '' : 'warn'],
    [tx('s.nativeTerminalModel.9'), runtime?.native_terminal?.persistent ? tx('s.nativeTerminalModel.10') : tx('s.nativeTerminalModel.11'), ''],
    [tx('s.nativeTerminalModel.12'), tx('s.nativeTerminalModel.13', { sessionsLength: sessions.length }), ''],
  ];
}

/**
 * herdr 不可用时的醒目提示：具体原因 + 处理步骤。后端原因末尾附带的通用安装说明拆掉，
 * 由固定步骤展示，避免同一句话重复两遍。
 */
export function herdrUnavailableNotice(reason, { installable = false } = {}) {
  const text = String(reason || '').trim();
  if (!text) return null;
  const index = text.indexOf(HERDR_HINT_PREFIX);
  const cause = (index > 0 ? text.slice(0, index) : text).trim();
  return {
    cause,
    steps: [
      installable ? tx('s.nativeTerminalModel.29') : tx('s.nativeTerminalModel.14'),
      tx('s.nativeTerminalModel.15'),
      tx('s.nativeTerminalModel.16'),
    ],
  };
}

/** 终端列表行：pane、目录与状态；重启后接回的终端单独标注。 */
export function nativeTerminalRows(sessions) {
  return (Array.isArray(sessions) ? sessions : [])
    .filter(session => session?.session_id)
    .map(session => ({
      key: `${session.provider_id || 'claude'}:${session.session_id}`,
      sessionId: session.session_id,
      pane: session.pane_id || tx('s.nativeTerminalModel.17'),
      directory: compactDirectory(session.cwd),
      cwd: session.cwd || '',
      state: [session.busy ? tx('s.nativeTerminalModel.18') : tx('s.nativeTerminalModel.19'), session.adopted ? tx('s.nativeTerminalModel.20') : ''].filter(Boolean).join(' · '),
    }));
}

/** 远程节点原生终端接口的结果说明：离线、旧版本、读取失败都显式展示。 */
export function remoteNativeTerminalNotice(view) {
  if (!view) return null;
  if (view.error) return { tone: 'warn', text: tx('s.nativeTerminalModel.21', { error: view.error }) };
  if (view.online === false) return { tone: 'warn', text: tx('s.nativeTerminalModel.22') };
  if (Array.isArray(view.unsupported) && view.unsupported.length > 0) return { tone: 'warn', text: tx('s.nativeTerminalModel.23') };
  if (Array.isArray(view.errors) && view.errors.length > 0) return { tone: 'warn', text: tx('s.nativeTerminalModel.21', { error: view.errors[0].error }) };
  if (!Array.isArray(view.terminals) || view.terminals.length === 0) return { tone: 'empty', text: NO_TERMINAL_TEXT };
  return null;
}

export const NO_TERMINAL_TEXT = tx('s.nativeTerminalModel.24');

/** 会话详情中的原生终端信息；会话未由当前服务持有时 pane 为空。 */
export function sessionNativeTerminal(session) {
  const native = session?.native_terminal;
  if (native?.mode !== 'herdr') return null;
  return {
    pane: native.pane_id || '',
    adopted: native.adopted === true,
    live: Boolean(native.pane_id),
    hint: native.pane_id ? tx('s.nativeTerminalModel.25', { HERDR_ATTACH_COMMAND }) : tx('s.nativeTerminalModel.26'),
  };
}

/** herdr 会话仍在原生终端运行时另起 resume 会双写同一历史：不导出命令，只提示去 pane 接手。 */
export function herdrResumeNote(session) {
  const native = session?.native_terminal;
  if (native?.mode !== 'herdr') return '';
  return native.pane_id
    ? tx('s.nativeTerminalModel.27', { pane_id: native.pane_id })
    : tx('s.nativeTerminalModel.28');
}

function compactDirectory(path = '') {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return tx('s.nativeTerminalModel.17');
  return parts.length <= 2 ? parts.join('/') : `…/${parts.slice(-2).join('/')}`;
}
