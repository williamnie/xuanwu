/// <reference lib="dom" />
import type { LoginRequest } from "./chatgptPanel.ts";
import { note, tag } from "./dom.ts";
import type { SearchView } from "./search.ts";

const names = { codex: "模型自带的", brave: "Brave", tavily: "Tavily", searxng: "SearXNG", custom: "自填地址" };

/** 搜索单独试、单独存。只在输入框里暂存密钥，切换服务、离开页面或提交时清掉。 */
export function searchPanel(request: LoginRequest) {
  const pick = tag("select", "ds-input", { "aria-label": "搜索", "data-draft": "搜索" },
    ...Object.entries(names).map(([value, label]) => tag("option", "", { value }, label)));
  const current = note(""), problem = tag("div", "lab-problem", { role: "alert" });
  const field = tag("label", "lab-field");
  const hint = note(""), trial = note("先搜一次“维基百科 官网”，搜到才换。试搜可能收费。");
  const submit = tag("button", "ds-btn", { type: "submit" }, "试搜并保存");
  const message = tag("div", "lab-note", { role: "status" });
  const root = tag("form", "lab-section", { "aria-label": "搜索设置", autocomplete: "off" },
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, "搜索"), pick),
    current, problem, field, hint, trial, submit, message);
  let view: SearchView, input: HTMLInputElement | undefined, busy = false;

  function draw() {
    const id = pick.value;
    const unsupported = id === "codex" && !view.canHost;
    current.hidden = id === view.provider || !!view.problem;
    current.textContent = "现在用的是 " + names[view.provider] + "。";
    problem.textContent = id === view.provider ? view.problem ?? "" : unsupported ? "这个帮手用不了自带搜索，请另选一项。" : "";
    problem.hidden = !problem.textContent;
    submit.disabled = trial.hidden = hint.hidden = unsupported;
    field.replaceChildren();
    field.hidden = id === "codex";
    input = undefined;
    if (id === "codex") {
      hint.textContent = "只有 OpenAI 和 Codex 的帮手能用自带搜索。";
      return;
    }
    const key = id === "brave" || id === "tavily";
    const usingKey = view.saved.includes(id) && (id !== view.provider || !view.problem);
    const saved = key ? usingKey || view.env : id === view.provider && view.hasAddress && !view.problem;
    const title = key ? "搜索密钥" : "搜索地址";
    const placeholder = saved ? "留空沿用原来的" : key ? "粘贴密钥" : id === "searxng" ? "例如 http://localhost:8080" : "例如 https://example.com/search";
    input = tag("input", "ds-input", { type: key ? "password" : "url", "aria-label": title, placeholder,
      spellcheck: "false", autocomplete: key ? "new-password" : "off" });
    if (!key) input.dataset.draft = "搜索地址-" + id;
    input.required = !saved;
    field.append(tag("span", "ds-mono-label", {}, title), input);
    if (key) hint.textContent = usingKey ? "已存密钥。填新密钥就能更换。" : view.env
      ? "留空会用环境变量里的密钥。填了就优先用这里的。" : "密钥只保存在这台电脑上，不会给帮手看。";
    else hint.textContent = id === "searxng" ? "填站点地址，不用加 /search。请先打开 JSON 搜索。" : "填能返回 JSON 搜索结果的完整地址，不要带密钥。";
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
    message.replaceChildren(tag("span", "ds-spinner"), " 正在试搜…");
    const reply = await request(body, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    busy = submit.disabled = pick.disabled = false;
    if (reply) {
      message.textContent = "已搜到并保存，下次查资料就生效。";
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
