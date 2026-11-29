import { connectorsApi } from '../api/connectors.js';
import { message } from '../store/toastStore';

// MCP server 访问凭据的接口调用：OAuth 登录、断开，以及保存玄武安装时列出的密钥。

export async function startSignIn(server, { loadAll, setError }) {
  // 先在点击时同步打开空白页，拿到授权地址后再跳转，避免被浏览器当成弹窗拦截。
  const popup = window.open('', '_blank');
  if (popup) popup.opener = null;
  try {
    const result = await connectorsApi.startPiMcpOAuth(server.id, window.location.origin);
    if (result.status === 'redirect' && result.authorization_url) {
      if (popup) popup.location.href = result.authorization_url;
      else window.location.assign(result.authorization_url);
      message.success('已打开授权页；完成后回到这里刷新');
    } else {
      popup?.close();
      message.success('已授权');
    }
    await loadAll();
  } catch (err) {
    popup?.close();
    setError(err.message || '无法开始授权');
  }
}

export async function finishSignIn(server, redirectedURL, { loadAll, setError }) {
  try { await connectorsApi.completePiMcpOAuth(server.id, redirectedURL.trim()); message.success('授权完成，已读取工具清单'); await loadAll(); }
  catch (err) { setError(err.message || '完成授权失败'); }
}

export async function disconnectSignIn(server, { loadAll, setError }) {
  try { await connectorsApi.disconnectPiMcpOAuth(server.id); message.success('已断开授权'); await loadAll(); }
  catch (err) { setError(err.message || '断开授权失败'); }
}

/** 已存的值以 [redacted] 回传，服务端据此保留原值；只覆盖这次填写的项。 */
export async function saveServerSecrets(server, values, { loadAll, setError }) {
  const env = { ...(server.env || {}) };
  const headers = { ...(server.headers || {}) };
  for (const [key, value] of Object.entries(values)) {
    if (!value) continue;
    const [kind, ...rest] = key.split(':');
    (kind === 'header' ? headers : env)[rest.join(':')] = value;
  }
  const transport = server.transport_type === 'stdio'
    ? { args: server.args || [], command: server.command, cwd: server.cwd || '', env, type: 'stdio' }
    : { headers, type: server.transport_type, url: server.url };
  try { await connectorsApi.patchPiMcpServer(server.id, { transport }); message.success('密钥已保存；启用后点 Inspect 读取工具'); await loadAll(); }
  catch (err) { setError(err.message || '保存密钥失败'); }
}
