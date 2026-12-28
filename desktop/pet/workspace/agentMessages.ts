import { icon, tag, prose } from "../../../backend-ts/src/core/web/dom.ts";
import { mini } from "./views.ts";

export function copyButton(label: string, text: string, target: HTMLElement) {
  const button = mini(label, "copy", async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.replaceChildren(icon("check", 14));
      button.title = "已复制";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(target);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      button.title = "已选中，请手动复制";
    }
    window.setTimeout(() => {
      button.replaceChildren(icon("copy", 14));
      button.title = label;
    }, 1600);
  });
  return button;
}

export function message(text: string, time: string, who: string, quote?: (text: string) => void) {
  const user = who === "你";
  const date = new Date(time);
  const content = user ? tag("div", "agent-bubble", {}, text) : prose(text);
  for (const pre of content.querySelectorAll("pre")) {
    const block = tag("div", "agent-code");
    pre.replaceWith(block);
    block.append(copyButton("复制代码", pre.textContent ?? "", pre), pre);
  }
  const actions = tag(
    "div",
    "line agent-message-actions",
    {},
    copyButton("复制消息", text, content),
    quote && mini("引用消息", "quote", () => quote(text)),
    tag(
      "time",
      "",
      { datetime: time, title: date.toLocaleString() },
      date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    ),
  );
  return tag(
    "div",
    user ? "agent-user" : "agent-answer",
    { "aria-label": who + " · " + date.toLocaleString() },
    content,
    actions,
  );
}
