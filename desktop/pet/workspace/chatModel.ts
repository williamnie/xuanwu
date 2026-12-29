import { ui } from "./ui.ts";
import { icon, paint, tag, type State } from "../../../backend-ts/src/core/web/dom.ts";
import { popup } from "./agentSidebar.ts";
import { modelOptions, type ModelOption } from "./chatInput.ts";
import { post } from "./client.ts";
import { action, spacer } from "./views.ts";

export function chatModel(update: () => void) {
  const label = tag("span", "cut");
  const trigger = tag("button", "action", { type: "button", "aria-controls": "chat-models" }, label, icon("chevron-down", 13));
  const panel = tag("div", "agent-menu agent-scroll", { id: "chat-models", role: "group", "aria-label": "切换主脑模型" });
  const { wrap, close } = popup(trigger, panel);
  wrap.classList.add("agent-model", "chat-model");
  let options: ModelOption[] = [];
  let models: State["models"];
  let fallback = "", switching = false;

  function show(s: Pick<State, "models" | "model">) {
    panel.ariaLabel = ui("切换主脑模型", "Change main model");
    models = s.models;
    fallback = s.model;
    if (switching) return;
    options = models ? modelOptions(models) : [];
    const active = options.find((o) => o.selected);
    const sameName = active && options.some((o) => !o.selected && o.choice.model === active.choice.model);
    label.textContent = sameName ? active.label : active?.choice.model ?? fallback;
    trigger.disabled = !options.some((o) => !o.selected && !o.disabled);
    trigger.title = (active?.label ?? fallback) + (trigger.disabled ? ui("（暂无其他模型）", " (No other models)") : ui("（试通后，下轮生效）", " (Applies next turn after a connection check)"));
    trigger.setAttribute("aria-label", ui("切换主脑模型，当前为 ", "Change main model. Current model: ") + (active?.label ?? fallback));
    paint(panel, options, () => {
      close();
      const groups = new Map<string, HTMLElement>();
      for (const o of options) {
        let group = groups.get(o.choice.provider);
        if (!group) {
          group = tag("div", "", {}, tag("div", "agent-caption", {}, o.source));
          groups.set(o.choice.provider, group);
        }
        const button = action(o.label, () => {
          close();
          trigger.focus();
          void choose(o.choice);
        });
        button.setAttribute("aria-pressed", String(o.selected));
        if (o.disabled) button.setAttribute("aria-disabled", "true");
        button.replaceChildren(tag("span", "cut", {}, o.choice.model), spacer());
        if (o.selected) button.append(icon("check", 14));
        group.append(button);
      }
      return [...groups.values()];
    });
  }

  async function choose(main: ModelOption["choice"]) {
    // 快捷命令打开后名单可能已更新，只切到仍可用的那一项。
    const target = options.find((o) => o.choice.provider === main.provider && o.choice.model === main.model);
    if (trigger.disabled || !target || target.disabled || target.selected) return;
    switching = trigger.disabled = true;
    label.textContent = ui("切换中…", "Switching…");
    update();
    try {
      if (await post("models", { main }) && models) models = { ...models, main };
    } finally {
      switching = false;
      show({ models, model: fallback });
      update();
    }
  }

  return {
    wrap, show, choose,
    get options() { return options; },
    get switching() { return switching; },
  };
}
