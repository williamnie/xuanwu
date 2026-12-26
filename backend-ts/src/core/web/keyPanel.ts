/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { KeyView } from "../apiKeys.ts";
import type { LoginRequest } from "./chatgptPanel.ts";
import { button, note, tag } from "./dom.ts";
import type { ModelView } from "./models.ts";

/** 密钥只在输入框里待到提交，不放进网页快照，也不回填。 */
export function keyPanel(request: LoginRequest, first = false) {
  const root = tag("section", "lab-section", { "aria-label": t("apiKeys") });
  const message = tag("div", "lab-note", { role: "status" });
  const report = (error: string) => message.replaceChildren(tag("span", "lab-problem", {}, error));
  let view: ModelView, editing = "", busy = false, previous = "";
  function edit(provider = "") {
    editing = provider;
    message.replaceChildren();
    draw();
    root.querySelector("input")?.focus();
  }

  function form(one: KeyView, used: string) {
    const custom = one.provider === "custom", adding = custom && !one.configured;
    const box = tag("form", "lab-field", { autocomplete: "off", "aria-label": one.name });
    function field(title: string, placeholder: string, type = "text") {
      const input = tag("input", "ds-input", { type, placeholder, "aria-label": title, spellcheck: "false", autocomplete: type === "password" ? "new-password" : "off" });
      if (type !== "password") {
        input.dataset.edit = one.provider;
        input.dataset.draft = one.provider + "/" + title;
      }
      input.required = type !== "password" || !custom;
      box.append(tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, title), input));
      return input;
    }
    const name = adding && field(t("name"), t("nameHint"));
    const baseUrl = adding && field(t("apiUrl"), t("apiExample"), "url");
    if (adding) box.append(note(t("trustedEndpoint")));
    let model = adding ? field(t("modelId"), t("providerId")) : undefined;
    const key = field(custom ? t("optionalKey") : t("apiKeys"), one.hasKey ? t("newKey") : t("pasteKey"), "password");
    if (!custom && !used) {
      model = field(t("testModel"), t("availableModel"));
      model.value = one.model;
    }
    if (custom && one.hasKey) box.append(note(t("emptyKey")));
    if (used) box.append(note(t("testFirst") + used + t("replaceHint")));
    const save = tag("button", first ? "ds-btn ds-btn--primary" : "ds-btn", { type: "submit" }, first ? t("testContinue") : t("testSave"));
    const cancel = button(t("cancel"), async () => edit());
    box.append(tag("div", "lab-actions", {}, save, cancel));
    box.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      const body = { act: "save", provider: one.provider, apiKey: key.value, model: model?.value,
        ...(name && baseUrl ? { name: name.value, baseUrl: baseUrl.value } : {}) };
      key.value = "";
      busy = true;
      for (const control of box.querySelectorAll("input, button")) control.setAttribute("disabled", "");
      message.replaceChildren(tag("span", "ds-spinner"), t("waitingModel"));
      const ok = await request(body, report);
      busy = false;
      if (ok) {
        editing = "";
        message.textContent = first ? t("modelReady") : (name ? name.value : one.name) + (used ? t("replaced") : t("tested"));
        draw();
      } else {
        for (const control of box.querySelectorAll("input, button")) control.removeAttribute("disabled");
        key.focus();
      }
    };
    return box;
  }

  function draw() {
    root.replaceChildren(tag("strong", "lab-row-title", {}, t("apiKeys")),
      note(first ? t("testKey") : t("keyIntro")));
    for (const one of view.keys) {
      const { provider, name, configured, hasKey } = one, custom = provider === "custom";
      if (first && editing && editing !== provider) continue;
      const used = [view.main.provider === "key:" + provider && t("main"), view.helper.provider === "key:" + provider && t("helper")].filter(Boolean).join(t("and"));
      const status = hasKey ? t("keySaved") : configured ? t("keyless") : custom ? t("compatible") : t("noKey");
      const title = tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, name),
        note(status + (custom && configured ? " · " + one.model : "")), used ? note(used + t("inUse")) : null);
      const actions = tag("div", "lab-actions", {},
        button(hasKey ? t("replaceKey") : custom && !configured ? t("add") : t("enterKey"), async () => { if (!busy) edit(provider); }, { small: true }));
      if (configured) actions.append(button(t("deleteKey"), async () => {
        if (busy) return;
        busy = true;
        editing = "";
        if (await request({ act: "remove", provider }, report)) message.textContent = name + t("deleted");
        busy = false;
        draw();
      }, { small: true, danger: true, off: !!used }));
      root.append(tag("div", "lab-row", {}, title, editing === provider ? null : actions));
      if (editing === provider) root.append(form(one, used), message);
    }
    if (!editing) root.append(message);
  }
  function show(next: ModelView, draft?: string) {
    const state = JSON.stringify([next.keys, next.main, next.helper]);
    if (state === previous) return;
    previous = state;
    if (view && !busy && (view.main.provider !== next.main.provider || view.helper.provider !== next.helper.provider)) message.replaceChildren();
    view = next;
    if (!busy && !editing) {
      if (draft && next.keys.some(one => one.provider === draft)) editing = draft;
      draw();
    }
  }
  return { root, show, get busy() { return busy; }, clear() { if (editing && !busy) edit(); } };
}
