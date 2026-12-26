/// <reference lib="dom" />
import { chatgptPanel, type LoginRequest } from "./chatgptPanel.ts";
import { keyPanel } from "./keyPanel.ts";
import { searchPanel } from "./searchPanel.ts";
import { note, paint, tag } from "./dom.ts";
import type { ModelSettings, ModelView } from "./models.ts";

/** 两格一起保存。试问时留在原地，随时推来的对话、用量等变化不打断选择。 */
export function modelPanel(save: (change: Partial<ModelSettings>, report: (text: string) => void) => Promise<boolean>, login: LoginRequest, keyRequest: LoginRequest, searchRequest: LoginRequest, first = false) {
  const account = chatgptPanel(login, first), keys = keyPanel(keyRequest, first), search = searchPanel(searchRequest);
  const main = tag("select", "ds-input", { "aria-label": "主脑", "data-draft": "主脑" });
  const helper = tag("select", "ds-input", { "aria-label": "帮手", "data-draft": "帮手" });
  const field = (title: string, control: HTMLSelectElement, about: string) =>
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, title), control, note(about));
  const billing = note("");
  function showBilling() {
    const using = [main, helper].filter(box => view.keys.some(one => one.hasKey && box.value.startsWith("key:" + one.provider + "/")));
    billing.hidden = !using.length;
    billing.textContent = using.map(box => box.getAttribute("aria-label")).join("和") + "用接口密钥，按量付费。";
  }
  const submit = tag("button", "ds-btn", { type: "submit" }, "试问并保存");
  const message = tag("div", "lab-note", { role: "status" });
  const form = tag("form", "lab-section", { "aria-label": "模型" },
    note("默认沿用这台电脑的 Codex 登录。玄武只读，不会替 Codex 续期。主脑和帮手可以分开选。"),
    field("主脑", main, "跟你对话，安排待办，决定下一步做什么。建议选能力强的模型。"),
    field("帮手", helper, "分拣来信、上网查资料，也替你开分身办事。"),
    billing, note("先问一句，能回话才换。下一回合生效，手头的事由原来的模型做完。"),
    submit, message, note("这里的选择不影响派出去写代码时用的模型。"));

  const root = tag("div", "", {}, form, search.root, keys.root, account.root);
  const tabs = tag("nav", "ds-tabs", { "aria-label": "接入方式" });
  const ways = [["openai", "ChatGPT 登录"], ["key", "接口密钥"], ["openai-codex", "沿用 Codex"]] as const;
  let way: string = "openai";
  if (first) {
    root.replaceChildren(tabs, account.root, keys.root, form);
    submit.classList.add("ds-btn--primary");
    submit.textContent = "试问并继续";
    main.setAttribute("aria-label", "选模型");
    form.replaceChildren(field("选模型", main, "主脑和帮手先用同一个模型，以后可以在设置里分开选。"), submit, message);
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
    const names = new Map(view.keys.map(one => ["key:" + one.provider, one.name + (one.hasKey ? " · 按量付费" : "")]));
    for (const [box, current] of [[main, view.main], [helper, view.helper]] as const) {
      box.replaceChildren(...view.choices.map(one => tag("option", "", { value: key(one) },
        (names.get(one.provider) ?? (one.provider === "openai" ? "ChatGPT" : "Codex")) + " · " + one.model)));
      if (current.provider === "openai" && !view.choices.some(one => key(one) === key(current))) {
        const hint = view.chatgpt.status === "limited" ? "已暂停" : view.chatgpt.status === "checking" ? "检查中" : "未登录";
        box.append(tag("option", "", { value: key(current), disabled: "" }, "ChatGPT · " + current.model + "（" + hint + "）"));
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
    message.replaceChildren(tag("span", "ds-spinner"), " 正在等新模型回话…");
    const ok = await save(change, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    if (first) {
      busy = main.disabled = helper.disabled = false;
      submit.disabled = ok;
      if (ok) message.textContent = "模型已接上。";
      return;
    }
    if (ok) { view = { ...view, ...change }; message.textContent = "已保存，下一回合就用新模型。"; }
    reset();
    busy = main.disabled = helper.disabled = false;
  };
  return { root, show, clear() { keys.clear(); search.clear(); } };
}
