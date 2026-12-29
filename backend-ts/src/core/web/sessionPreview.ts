/// <reference lib="dom" />
import type { AppAgentSession } from "../../app/appSessionContract.ts";

/** 正文只在打开的这一轮显示。临时文本不写回历史，结束时用原会话重新核对。 */
export function sessionPreview(root: HTMLElement, reload: () => Promise<void>, render: (text: string) => void) {
  let session = "", message = "", text = "";
  let live: EventSource | undefined;
  const visible = () => root.isConnected && !root.hidden && !document.hidden;
  function close() {
    live?.close();
    live = undefined;
  }
  function sync() {
    if (!visible() || !message) return close();
    if (live) return;
    let source: EventSource;
    try { source = live = new EventSource("/api/events?" + new URLSearchParams({ session, message })); }
    catch { return; } // 旧 WebView 可能不支持自定义协议的 SSE，仍走原有刷新。
    source.onerror = () => { if (source === live && source.readyState === EventSource.CLOSED) close(); };
    // 旧中枢会忽略查询参数，返回全局状态。关掉多余的连接，沿用定时刷新。
    source.onmessage = () => source.close();
    source.addEventListener("session", event => {
      if (source !== live || !visible()) return;
      const data = JSON.parse((event as MessageEvent).data);
      if (data.message_id !== message) return;
      if (typeof data.text === "string") {
        if (data.text === text) return;
        text = data.text;
        render(text);
      } else {
        if (data.done) close();
        void reload();
      }
    });
  }
  document.addEventListener("visibilitychange", sync);
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  return (one: AppAgentSession | undefined, repainted: boolean) => {
    const last = one?.messages?.at(-1);
    const key = one?.open && one.agent === "claude" && last && !["completed", "failed"].includes(last.status) ? one.subject_key ?? "" : "";
    const id = key && last ? last.message_id : "";
    if (session !== key || message !== id) {
      close();
      session = key;
      message = id;
      text = "";
    }
    sync();
    if (repainted && text) render(text);
  };
}
