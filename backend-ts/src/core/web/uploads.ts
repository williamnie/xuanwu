/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { icon, type Kid, tag } from "./dom.ts";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const TYPES = "只支持 PNG、JPEG、GIF、WebP 图片";
interface Draft { file: File; look?: string; id?: string; problem?: string; cut: AbortController }

/** 一个附件的小卡：图看得到，文件看得到类型和名字。 */
function thumb(name: string, look?: string): Kid[] {
  return [look ? tag("img", "", { src: look, alt: name }) : tag("span", "lab-file", {}, icon("file-text", 16), tag("span", "ds-mono-label", {}, /\.([^.]{1,5})$/.exec(name)?.[1] ?? "文件")), tag("span", "lab-pick-name", {}, name)];
}

export function fileLink(file: { id: string; name: string; kind?: "image" | "file" }): HTMLElement {
  const href = `/api/file/${encodeURIComponent(file.id)}`;
  return tag("a", "lab-pick", { href, target: "_blank", rel: "noopener", title: file.name }, ...thumb(file.name, file.kind === "file" ? undefined : href));
}

/** 对话和新建 Issue 各用一份，选中就传。删掉或关闭后，迟到的回音不再更新预览。 */
export function uploads(options: { report(text: string): void; imagesOnly?: boolean; changed?(pending: boolean, problem?: string): void }) {
  const { imagesOnly } = options;
  const picks = tag("div", "lab-picks", { "aria-label": imagesOnly ? "图片附件" : "要发的附件", hidden: "" });
  const picker = tag("input", "", { type: "file", multiple: "", hidden: "", ...(imagesOnly ? { accept: IMAGES.join(",") } : {}) });
  let drafts: Draft[] = [];

  function paint(): void {
    picks.hidden = !drafts.length;
    picks.replaceChildren(...drafts.map(draft => {
      const off = tag("button", "ds-icon-btn", { type: "button", "aria-label": `去掉 ${draft.file.name}` }, icon("x", 13));
      off.onclick = () => drop(draft);
      return tag("div", "lab-pick", { title: draft.problem ?? draft.file.name, "data-state": draft.problem ? "error" : draft.id ? "ready" : "sending" }, ...thumb(draft.problem ?? draft.file.name, draft.look), off);
    }));
    options.changed?.(drafts.some(one => !one.id && !one.problem), drafts.find(one => one.problem)?.problem);
  }

  function drop(...removed: Draft[]): void {
    for (const draft of removed) {
      draft.cut.abort();
      if (draft.look) URL.revokeObjectURL(draft.look);
    }
    drafts = drafts.filter(one => !removed.includes(one));
    paint();
  }

  async function send(draft: Draft): Promise<void> {
    const form = new FormData();
    form.append("file", draft.file);
    try {
      const response = await fetch("/api/upload", { method: "POST", body: form, signal: draft.cut.signal });
      const answer = await response.json() as { id?: string; kind?: string; error?: string };
      if (!response.ok || !answer.id) draft.problem = answer.error ?? "没传上去";
      else if (imagesOnly && answer.kind !== "image") draft.problem = "无法识别这张图片";
      else draft.id = answer.id;
    } catch { draft.problem = "没传上去"; }
    if (!draft.cut.signal.aborted) paint();
  }

  function add(files: Iterable<File>): void {
    const room = 10 - drafts.length;
    const list = [...files];
    if (list.length > room) options.report(imagesOnly ? "最多带 10 张图片，多出来的没加" : "一句话最多带 10 个附件，多出来的没加");
    for (const file of list.slice(0, room)) {
      const image = IMAGES.includes(file.type) || (!file.type && /\.(png|jpe?g|gif|webp)$/i.test(file.name));
      const draft: Draft = { file, cut: new AbortController(), look: image ? URL.createObjectURL(file) : undefined };
      drafts.push(draft);
      if (imagesOnly && !image) draft.problem = TYPES;
      else void send(draft);
    }
    paint();
  }
  function paste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data) return;
    const files = data.files.length ? data.files : [...data.items].map(item => item.getAsFile()).filter((file): file is File => !!file);
    if (files.length) { event.preventDefault(); add(files); }
  }
  picker.onchange = () => { add(picker.files ?? []); picker.value = ""; };
  return { picks, picker, add, paste, drop, get drafts() { return drafts.slice(); } };
}
