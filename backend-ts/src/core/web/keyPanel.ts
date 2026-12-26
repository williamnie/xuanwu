/// <reference lib="dom" />
import type { KeyView } from "../apiKeys.ts";
import type { LoginRequest } from "./chatgptPanel.ts";
import { button, note, tag } from "./dom.ts";
import type { ModelView } from "./models.ts";

/** 密钥只在输入框里待到提交，不放进网页快照，也不回填。 */
export function keyPanel(request: LoginRequest, first = false) {
  const root = tag("section", "lab-section", { "aria-label": "接口密钥" });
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
    const name = adding && field("名字", "例如 家里的模型");
    const baseUrl = adding && field("接口地址", "例如 http://localhost:8080/v1", "url");
    if (adding) box.append(note("用兼容 OpenAI 的聊天接口。请只填你信任的地址。"));
    let model = adding ? field("模型名", "按服务提供的名字填写") : undefined;
    const key = field(custom ? "密钥（可不填）" : "接口密钥", one.hasKey ? "填新密钥" : "粘贴密钥", "password");
    if (!custom && !used) {
      model = field("试问模型（可以不改）", "填你能用的模型名");
      model.value = one.model;
    }
    if (custom && one.hasKey) box.append(note("留空会试着不用密钥连接，能回话才去掉原来的密钥。"));
    if (used) box.append(note("会先试问" + used + "正在用的模型，能回话才换密钥。"));
    const save = tag("button", first ? "ds-btn ds-btn--primary" : "ds-btn", { type: "submit" }, first ? "试问并继续" : "试问并保存");
    const cancel = button("取消", async () => edit());
    box.append(tag("div", "lab-actions", {}, save, cancel));
    box.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      const body = { act: "save", provider: one.provider, apiKey: key.value, model: model?.value,
        ...(name && baseUrl ? { name: name.value, baseUrl: baseUrl.value } : {}) };
      key.value = "";
      busy = true;
      for (const control of box.querySelectorAll("input, button")) control.setAttribute("disabled", "");
      message.replaceChildren(tag("span", "ds-spinner"), " 正在等模型回话…");
      const ok = await request(body, report);
      busy = false;
      if (ok) {
        editing = "";
        message.textContent = first ? "模型已接上。" : (name ? name.value : one.name) + (used ? " 已换好，下次就生效。" : " 已试通。请在上面选给主脑或帮手用。");
        draw();
      } else {
        for (const control of box.querySelectorAll("input, button")) control.removeAttribute("disabled");
        key.focus();
      }
    };
    return box;
  }

  function draw() {
    root.replaceChildren(tag("strong", "lab-row-title", {}, "接口密钥"),
      note(first ? "试通后，主脑和帮手都用这个模型。接口可能按量收费，试问也算一次。" : "没有 ChatGPT 订阅也能用。用密钥按量付费，试问也可能收费。玄武不会自动切换。"));
    for (const one of view.keys) {
      const { provider, name, configured, hasKey } = one, custom = provider === "custom";
      if (first && editing && editing !== provider) continue;
      const used = [view.main.provider === "key:" + provider && "主脑", view.helper.provider === "key:" + provider && "帮手"].filter(Boolean).join("和");
      const status = hasKey ? "已填密钥" : configured ? "不用密钥" : custom ? "兼容 OpenAI" : "未填密钥";
      const title = tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, name),
        note(status + (custom && configured ? " · " + one.model : "")), used ? note(used + "在用，先换掉才能删。") : null);
      const actions = tag("div", "lab-actions", {},
        button(hasKey ? "换密钥" : custom && !configured ? "添加" : "填密钥", async () => { if (!busy) edit(provider); }, { small: true }));
      if (configured) actions.append(button("删除", async () => {
        if (busy) return;
        busy = true;
        editing = "";
        if (await request({ act: "remove", provider }, report)) message.textContent = name + " 已删除。";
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
