/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { ChatGPTView } from "../chatgpt.ts";
import { button, note, tag } from "./dom.ts";

export type LoginRequest = (body: object, report: (text: string) => void) => Promise<Record<string, unknown> | undefined>;
const tones = { off: "idle", checking: "running", pending: "running", ready: "ok", limited: "error", relogin: "error", failed: "error" };

/** 只在登录状态变化时重画，别冲掉刚贴的网址。 */
export function chatgptPanel(request: LoginRequest, first = false) {
  const labels = { off: t("signedOut"), checking: t("verifying"), pending: t("signingIn"), ready: t("signedIn"), limited: t("limited"), relogin: t("signInAgain"), failed: t("loginFailed") };
  const root = tag("section", "lab-section", { "aria-label": t("chatgptLogin") });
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
      else report(t("allowPopups"));
    }
    const actions = tag("div", "lab-actions");
    const title = tag("div", "lab-actions", {}, tag("strong", "lab-row-title", {}, "ChatGPT"),
      tag("span", "ds-status-pill", { role: "status", "data-tone": tones[status] }, labels[status]));
    root.replaceChildren(title);
    if (status === "pending") {
      if (!view.message) actions.append(button(t("openLogin"), open));
      actions.append(button(t("cancelLogin"), () => act("cancel")));
      root.append(note(view.message ?? t("loginHint")), actions);
      if (view.manual) {
        const field = tag("input", "ds-input", { autocomplete: "off", spellcheck: "false", "aria-label": t("redirectUrl"), placeholder: t("pasteUrl") });
        const send = tag("button", "ds-btn", { type: "submit" }, t("submitUrl"));
        const form = tag("form", "lab-field", {}, note(t("redirectHint")),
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
      if (status === "ready") root.append(note(first ? t("loginSuccess") : t("renewal")));
      else if (status === "limited") {
        root.append(note(t("quotaHint")));
        actions.append(button(t("resumeChat"), () => act("resume")));
      } else {
        root.append(note(t("planHint")));
        const login = button(status === "off" ? t("loginChat") : t("relogin"), open);
        if (first) login.classList.add("ds-btn--primary");
        actions.append(login);
      }
      if (status === "ready" || status === "limited" || status === "relogin") actions.append(button(t("logout"), () => act("logout")));
      root.append(actions);
    }
    if (status === "checking" && view.message) root.append(tag("div", "lab-problem", {}, view.message), tag("div", "lab-actions", {}, button(t("logout"), () => act("logout"))));
    root.append(error);
  }
  return { root, show };
}
