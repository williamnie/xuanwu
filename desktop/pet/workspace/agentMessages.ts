import { icon, tag, prose } from "../../../backend-ts/src/core/web/dom.ts";
import { fileLink } from "../../../backend-ts/src/core/web/uploads.ts";
import type { MessageContent, MessageFile } from "./agentTranscript.ts";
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

function attachment(file: MessageFile) {
  const { name, kind, id, preview } = file;
  if (kind === "file" && id) return fileLink({ id, name, kind });
  const label = () =>
    tag(
      "span",
      "line agent-attachment",
      { title: name },
      icon(kind === "image" ? "paperclip" : "file-text", 14),
      tag("span", "cut", {}, kind === "image" && !/^图片 \d+$/.test(name) ? "图片 · " + name : name),
    );
  const src = id ? "/api/file/" + encodeURIComponent(id) : preview;
  if (!src) return label();
  const image = tag("img", "", { src, alt: name });
  const thumb = tag(
    "button",
    "lab-pick agent-image",
    { type: "button", title: name, "aria-label": "查看图片 " + name },
    image,
  );
  image.onerror = () => thumb.replaceWith(label());
  thumb.onclick = () => {
    const dialog = tag(
      "dialog",
      "desk-dialog agent-preview",
      { "aria-label": name },
      tag("img", "", { src, alt: name }),
    );
    dialog.append(mini("关闭图片", "x", () => dialog.close()));
    dialog.onclick = (event) => {
      if (event.target === dialog || event.target instanceof HTMLImageElement) dialog.close();
    };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  };
  return thumb;
}

export function message(body: string | MessageContent, time: string, who: string) {
  const user = who === "你";
  const { text, files } = typeof body === "string" ? { text: body, files: [] } : body;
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
    text && copyButton("复制消息", text, content),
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
    !!files.length && tag("div", "lab-picks agent-attachments", { "aria-label": "附件" }, ...files.map(attachment)),
    text && content,
    actions,
  );
}
