/// <reference lib="dom" />
import { t } from "./i18n.ts";
import { chatgptPanel, type LoginRequest } from "./chatgptPanel.ts";
import { keyPanel } from "./keyPanel.ts";
import { searchPanel } from "./searchPanel.ts";
import { note, paint, tag } from "./dom.ts";
import type { ModelSettings, ModelView } from "./models.ts";

/** 两格一起保存。试问时留在原地，随时推来的对话、用量等变化不打断选择。 */
export function modelPanel(save: (change: Partial<ModelSettings>, report: (text: string) => void) => Promise<boolean>, login: LoginRequest, keyRequest: LoginRequest, searchRequest: LoginRequest, first = false) {
  const account = chatgptPanel(login, first), keys = keyPanel(keyRequest, first), search = searchPanel(searchRequest);
  const main = tag("select", "ds-input", { "aria-label": t("main"), "data-draft": "main" });
  const helper = tag("select", "ds-input", { "aria-label": t("helper"), "data-draft": "helper" });
  const field = (title: string, control: HTMLSelectElement, about: string) =>
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, title), control, note(about));
  const billing = note("");
  function showBilling() {
    const using = [main, helper].filter(box => view.keys.some(one => one.hasKey && box.value.startsWith("key:" + one.provider + "/")));
    billing.hidden = !using.length;
    billing.textContent = using.map(box => box.getAttribute("aria-label")).join(t("and")) + t("apiBilling");
  }
  const submit = tag("button", "ds-btn", { type: "submit" }, t("testSave"));
  const message = tag("div", "lab-note", { role: "status" });
  const form = tag("form", "lab-section", { "aria-label": t("models") },
    note(t("modelIntro")),
    field(t("main"), main, t("mainHint")),
    field(t("helper"), helper, t("helperHint")),
    billing, note(t("switchHint")),
    submit, message, note(t("codingHint")));

  const root = tag("div", "", {}, form, search.root, keys.root, account.root);
  const tabs = tag("nav", "ds-tabs", { "aria-label": t("method") });
  const ways = [["openai", t("chatgptLogin")], ["key", t("apiKeys")], ["openai-codex", t("useCodex")]] as const;
  let way: string = "openai";
  if (first) {
    root.replaceChildren(tabs, account.root, keys.root, form);
    submit.classList.add("ds-btn--primary");
    submit.textContent = t("testContinue");
    main.setAttribute("aria-label", t("chooseModel"));
    form.replaceChildren(field(t("chooseModel"), main, t("firstHint")), submit, message);
  }
  function choose() {
    paint(tabs, way, () => ways.map(([id, name]) => {
      const tab = tag("button", "", { type: "button", ...(id === way ? { "aria-current": "page" } : {}) }, name);
      tab.onclick = () => {
        if (busy || keys.busy || way === id) return;
        keys.clear();
        message.replaceChildren();
        way = id;
        choose();
      };
      return tab;
    }));
    account.root.hidden = way !== "openai";
    keys.root.hidden = way !== "key";
    form.hidden = way === "key" || (way === "openai" && view.chatgpt.status !== "ready");
    const available = view.choices.filter(one => one.provider === way);
    const picked = available.find(one => key(one) === main.value) ?? available.find(one => one.model === view.main.model);
    main.replaceChildren(...available.map(one => tag("option", "", { value: key(one) }, one.model)));
    if (picked) main.value = key(picked);
    submit.disabled = busy || !main.value;
  }
  let view: ModelView, busy = false;
  const key = (one: ModelSettings["main"]) => one.provider + "/" + one.model;
  function reset() {
    main.value = main.dataset.saved = key(view.main);
    helper.value = helper.dataset.saved = key(view.helper);
    showBilling();
    submit.disabled = true;
  }
  function show(next: ModelView, draft?: string) {
    account.show(next.chatgpt);
    keys.show(next, draft);
    if (!first) search.show(next.search);
    if (view && JSON.stringify({ ...view, search: next.search }) === JSON.stringify(next)) return;
    if (view && view.chatgpt.status !== next.chatgpt.status && !busy) message.replaceChildren();
    view = next;
    if (first) {
      if (draft && view.keys.some(one => one.provider === draft)) way = "key";
      choose();
      return;
    }
    const selected = [main, helper].map(box => !busy && box.value !== box.dataset.saved ? box.value : "");
    const names = new Map(view.keys.map(one => ["key:" + one.provider, one.name + (one.hasKey ? t("metered") : "")]));
    for (const [box, current] of [[main, view.main], [helper, view.helper]] as const) {
      box.replaceChildren(...view.choices.map(one => tag("option", "", { value: key(one) },
        (names.get(one.provider) ?? (one.provider === "openai" ? "ChatGPT" : "Codex")) + " · " + one.model)));
      if (current.provider === "openai" && !view.choices.some(one => key(one) === key(current))) {
        const hint = view.chatgpt.status === "limited" ? t("paused") : view.chatgpt.status === "checking" ? t("checking") : t("signedOut");
        box.append(tag("option", "", { value: key(current), disabled: "" }, "ChatGPT · " + current.model + t("openParen") + hint + t("closeParen")));
      }
    }
    reset();
    [main, helper].forEach((box, i) => {
      if (view.choices.some(one => key(one) === selected[i])) box.value = selected[i];
    });
    update();
  }
  function update() {
    showBilling();
    submit.disabled = busy || !first && main.value === key(view.main) && helper.value === key(view.helper);
  }
  main.onchange = helper.onchange = () => { update(); message.replaceChildren(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    const change: Partial<ModelSettings> = {};
    if (first || main.value !== key(view.main)) change.main = view.choices.find(one => key(one) === main.value);
    if (!first && helper.value !== key(view.helper)) change.helper = view.choices.find(one => key(one) === helper.value);
    busy = main.disabled = helper.disabled = submit.disabled = true;
    message.replaceChildren(tag("span", "ds-spinner"), t("waitingNew"));
    const ok = await save(change, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    if (first) {
      busy = main.disabled = helper.disabled = false;
      submit.disabled = ok;
      if (ok) message.textContent = t("modelReady");
      return;
    }
    if (ok) { view = { ...view, ...change }; message.textContent = t("savedModel"); }
    reset();
    busy = main.disabled = helper.disabled = false;
  };
  return { root, show, clear() { keys.clear(); search.clear(); } };
}
