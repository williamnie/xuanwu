import { ui } from "./ui.ts";
import type { ModelView } from "../../../backend-ts/src/core/web/models.ts";
import { submitOnEnter } from "./agentConversation.ts";

export function chatKeys(menu: (e: KeyboardEvent) => boolean, submit: () => void) {
  let composing = false,
    ended = -Infinity;
  return {
    start() {
      composing = true;
    },
    end(e: Pick<CompositionEvent, "timeStamp">) {
      composing = false;
      ended = e.timeStamp;
    },
    up() {
      ended = -Infinity;
    },
    down(e: KeyboardEvent) {
      if (composing || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key !== "Enter") {
        menu(e);
        return;
      }
      if (e.shiftKey) return;
      // WebKit 有时在同一次选词回车的 keydown 前先发 compositionend。松键后立即放行。
      e.preventDefault();
      if (e.timeStamp - ended < 50 || !submitOnEnter(e) || menu(e)) return;
      submit();
    },
  };
}

export type ModelOption = ReturnType<typeof modelOptions>[number];

export function modelOptions({ main, choices, keys }: Pick<ModelView, "main" | "choices" | "keys">) {
  const names = new Map(keys.map((k) => ["key:" + k.provider, k.name + (k.hasKey ? ui(" · 按量付费", " · Pay as you go") : "")]));
  function option(choice: ModelView["main"], disabled = false) {
    const { provider, model } = choice;
    const source = names.get(provider) ?? (provider === "openai" ? "ChatGPT" : "Codex");
    return {
      choice,
      source,
      label: source + " · " + model,
      selected: provider === main.provider && model === main.model,
      disabled,
    };
  }
  const options = choices.map((choice) => option(choice));
  if (!options.some((o) => o.selected)) options.push(option(main, true));
  return options;
}
