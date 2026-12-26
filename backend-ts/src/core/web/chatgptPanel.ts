/// <reference lib="dom" />
import type { ChatGPTView } from "../chatgpt.ts";
import { button, note, tag } from "./dom.ts";

export type LoginRequest = (body: object, report: (text: string) => void) => Promise<Record<string, unknown> | undefined>;
const labels = { off: "未登录", checking: "正在检查", pending: "登录中", ready: "已登录", limited: "额度用完", relogin: "要重新登录", failed: "登录失败" };
const tones = { off: "idle", checking: "running", pending: "running", ready: "ok", limited: "error", relogin: "error", failed: "error" };

/** 只在登录状态变化时重画，别冲掉刚贴的网址。 */
export function chatgptPanel(request: LoginRequest, first = false) {
  const root = tag("section", "lab-section", { "aria-label": "ChatGPT 登录" });
  let previous = "";
  function show(view: ChatGPTView) {
    if (JSON.stringify(view) === previous) return;
    previous = JSON.stringify(view);
    const { status, attempt } = view;
    const error = tag("div", "lab-problem", { role: "alert" });
    error.hidden = true;
    const report = (text: string) => { error.textContent = text; error.hidden = !text; };
    const act = (act: string) => request({ act, attempt }, report);
    // 趁点击时开标签页，等请求回来了再转过去。浏览器拦了也能手动打开。
    async function open() {
      const page = window.open("about:blank", "_blank");
      if (page) page.opener = null;
      const answer = await act(attempt ? "open" : "login");
      if (typeof answer?.url !== "string") { page?.close(); return; }
      if (page) page.location.replace(answer.url);
      else report("请允许弹出窗口，再点“打开登录页”。");
    }
    const actions = tag("div", "lab-actions");
    const title = tag("div", "lab-actions", {}, tag("strong", "lab-row-title", {}, "ChatGPT"),
      tag("span", "ds-status-pill", { role: "status", "data-tone": tones[status] }, labels[status]));
    root.replaceChildren(title);
    if (status === "pending") {
      if (!view.message) actions.append(button("打开登录页", open));
      actions.append(button("取消登录", () => act("cancel")));
      root.append(note(view.message ?? "浏览器显示授权成功后，请回到这里。等玄武显示“已登录”才能使用。"), actions);
      if (view.manual) {
        const field = tag("input", "ds-input", { autocomplete: "off", spellcheck: "false", "aria-label": "登录后的完整网址", placeholder: "粘贴登录后的完整网址" });
        const send = tag("button", "ds-btn", { type: "submit" }, "提交网址");
        const form = tag("form", "lab-field", {}, note("如果浏览器没跳回来，把最后地址栏里的完整网址贴在这里。"),
          field, tag("div", "lab-actions", {}, send));
        form.onsubmit = async event => {
          event.preventDefault();
          if (send.disabled) return;
          send.disabled = true;
          const url = field.value;
          field.value = "";
          await request({ act: "paste", attempt, url }, report);
          send.disabled = false;
        };
        root.append(form);
      }
    } else if (status !== "checking") {
      if (view.message) root.append(tag("div", "lab-problem", {}, view.message));
      if (status === "ready") root.append(note(first ? "登录成功，请在下面选模型试问。" : "玄武会自动续期。在上面选 ChatGPT 模型，试问并保存后才会用。退出后这些模型会暂停。"));
      else if (status === "limited") {
        root.append(note("账号仍然登录着。玄武已暂停使用 ChatGPT，额度恢复后再点“继续使用”。"));
        actions.append(button("继续使用", () => act("resume")));
      } else {
        root.append(note("登录时需允许玄武使用 ChatGPT 套餐额度。玄武会自动续期，额度用完就停，不会转去按量付费。"));
        const login = button(status === "off" ? "登录 ChatGPT" : "重新登录", open);
        if (first) login.classList.add("ds-btn--primary");
        actions.append(login);
      }
      if (status === "ready" || status === "limited" || status === "relogin") actions.append(button("退出登录", () => act("logout")));
      root.append(actions);
    }
    if (status === "checking" && view.message) root.append(tag("div", "lab-problem", {}, view.message), tag("div", "lab-actions", {}, button("退出登录", () => act("logout"))));
    root.append(error);
  }
  return { root, show };
}
