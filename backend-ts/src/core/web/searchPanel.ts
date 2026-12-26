/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { LoginRequest } from "./chatgptPanel.ts";
import { note, tag } from "./dom.ts";
import type { SearchView } from "./search.ts";


/** 搜索单独试、单独存。只在输入框里暂存密钥，切换服务、离开页面或提交时清掉。 */
export function searchPanel(request: LoginRequest) {
  const names = { codex: t("builtIn"), brave: "Brave", tavily: "Tavily", searxng: "SearXNG", custom: t("custom") };
  const pick = tag("select", "ds-input", { "aria-label": t("search"), "data-draft": "search" },
    ...Object.entries(names).map(([value, label]) => tag("option", "", { value }, label)));
  const current = note(""), problem = tag("div", "lab-problem", { role: "alert" });
  const field = tag("label", "lab-field");
  const hint = note(""), trial = note(t("testSearchHint"));
  const submit = tag("button", "ds-btn", { type: "submit" }, t("testSearch"));
  const message = tag("div", "lab-note", { role: "status" });
  const root = tag("form", "lab-section", { "aria-label": t("searchSettings"), autocomplete: "off" },
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, t("search")), pick),
    current, problem, field, hint, trial, submit, message);
  let view: SearchView, input: HTMLInputElement | undefined, busy = false;

  function draw() {
    const id = pick.value;
    const unsupported = id === "codex" && !view.canHost;
    current.hidden = id === view.provider || !!view.problem;
    current.textContent = t("currentSearch") + names[view.provider] + t("period");
    problem.textContent = id === view.provider ? view.problem ?? "" : unsupported ? t("unsupportedSearch") : "";
    problem.hidden = !problem.textContent;
    submit.disabled = trial.hidden = hint.hidden = unsupported;
    field.replaceChildren();
    field.hidden = id === "codex";
    input = undefined;
    if (id === "codex") {
      hint.textContent = t("builtInHint");
      return;
    }
    const key = id === "brave" || id === "tavily";
    const usingKey = view.saved.includes(id) && (id !== view.provider || !view.problem);
    const saved = key ? usingKey || view.env : id === view.provider && view.hasAddress && !view.problem;
    const title = key ? t("searchKey") : t("searchUrl");
    const placeholder = saved ? t("keepKey") : key ? t("pasteKey") : id === "searxng" ? t("serverExample") : t("searchExample");
    input = tag("input", "ds-input", { type: key ? "password" : "url", "aria-label": title, placeholder,
      spellcheck: "false", autocomplete: key ? "new-password" : "off" });
    if (!key) input.dataset.draft = "search-url-" + id;
    input.required = !saved;
    field.append(tag("span", "ds-mono-label", {}, title), input);
    if (key) hint.textContent = usingKey ? t("changeSearchKey") : view.env
      ? t("envKey") : t("privateKey");
    else hint.textContent = id === "searxng" ? t("searxngHint") : t("customHint");
  }
  pick.onchange = () => { message.replaceChildren(); draw(); };
  root.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    const provider = pick.value;
    const value = input?.value.trim();
    const body = { provider, ...(value ? input?.type === "password" ? { apiKey: value } : { endpoint: value } : {}) };
    if (input) {
      if (input.type === "password") input.value = "";
      input.disabled = true;
    }
    busy = submit.disabled = pick.disabled = true;
    message.replaceChildren(tag("span", "ds-spinner"), t("testingSearch"));
    const reply = await request(body, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    busy = submit.disabled = pick.disabled = false;
    if (reply) {
      message.textContent = t("searchSaved");
      draw();
    } else if (input) { input.disabled = false; input.focus(); }
  };
  function show(next: SearchView) {
    if (view && JSON.stringify(next) === JSON.stringify(view)) return;
    const changed = !view || view.provider !== next.provider;
    view = next;
    pick.dataset.saved = view.provider;
    if (busy) return;
    if (changed) pick.value = view.provider;
    if (changed || !input?.value) draw();
  }
  return { root, show, clear() {
    if (!view || busy || (view.provider === pick.value && !input?.value && !message.textContent)) return;
    pick.value = view.provider;
    message.replaceChildren();
    draw();
  } };
}
