/// <reference lib="dom" />
import { chatgptPanel, type LoginRequest } from "./chatgptPanel.ts";
import { note, tag } from "./dom.ts";
import type { ModelSettings, ModelView } from "./models.ts";

/** 两格一起保存。试问时留在原地，随时推来的对话、用量等变化不打断选择。 */
export function modelPanel(save: (change: Partial<ModelSettings>, report: (text: string) => void) => Promise<boolean>, login: LoginRequest) {
  const account = chatgptPanel(login);
  const main = tag("select", "ds-input", { "aria-label": "主脑" });
  const helper = tag("select", "ds-input", { "aria-label": "帮手" });
  const field = (title: string, control: HTMLSelectElement, about: string) =>
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, title), control, note(about));
  const submit = tag("button", "ds-btn", { type: "submit" }, "试问并保存");
  const message = tag("div", "lab-note", { role: "status" });
  const form = tag("form", "lab-section", { "aria-label": "模型" },
    note("默认沿用这台电脑的 Codex 登录。玄武只读，不会替 Codex 续期。主脑和帮手可以分开选。"),
    field("主脑", main, "跟你对话，安排待办，决定下一步做什么。建议选能力强的模型。"),
    field("帮手", helper, "分拣来信、上网查资料，也替你开分身办事。"),
    note("先问一句，能回话才换。下一回合生效，手头的事由原来的模型做完。"),
    submit, message, note("这里的选择不影响派出去写代码时用的模型。"));

  const root = tag("div", "", {}, account.root, form);
  let view: ModelView, busy = false;
  const key = (one: ModelSettings["main"]) => one.provider + "/" + one.model;
  function reset() {
    main.value = key(view.main);
    helper.value = key(view.helper);
    submit.disabled = true;
  }
  function show(next: ModelView) {
    account.show(next.chatgpt);
    if (view && JSON.stringify(view) === JSON.stringify(next)) return;
    if (view && view.chatgpt.status !== next.chatgpt.status && !busy) message.replaceChildren();
    view = next;
    for (const [box, current] of [[main, view.main], [helper, view.helper]] as const) {
      box.replaceChildren(...view.choices.map(one => tag("option", "", { value: key(one) },
        (one.provider === "openai" ? "ChatGPT" : "Codex") + " · " + one.model)));
      if (current.provider === "openai" && !view.choices.some(one => key(one) === key(current))) {
        const hint = view.chatgpt.status === "limited" ? "已暂停" : view.chatgpt.status === "checking" ? "检查中" : "未登录";
        box.append(tag("option", "", { value: key(current), disabled: "" }, "ChatGPT · " + current.model + "（" + hint + "）"));
      }
    }
    reset();
  }
  main.onchange = helper.onchange = () => {
    submit.disabled = main.value === key(view.main) && helper.value === key(view.helper);
    message.replaceChildren();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    const change: Partial<ModelSettings> = {};
    if (main.value !== key(view.main)) change.main = view.choices.find(one => key(one) === main.value);
    if (helper.value !== key(view.helper)) change.helper = view.choices.find(one => key(one) === helper.value);
    busy = main.disabled = helper.disabled = submit.disabled = true;
    message.replaceChildren(tag("span", "ds-spinner"), " 正在等新模型回话…");
    const ok = await save(change, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    if (ok) { view = { ...view, ...change }; message.textContent = "已保存，下一回合就用新模型。"; }
    else reset();
    busy = main.disabled = helper.disabled = false;
  };
  return { root, show };
}
