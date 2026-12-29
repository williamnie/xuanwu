/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t } from "./i18n.ts";
import { icon, type Kid, tag } from "./dom.ts";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
interface Draft { name: string; look?: string; id?: string; problem?: string; cut: AbortController }

// 桌面端的自定义协议可能丢掉 FormData 里的文件引用。先把图片和表单边界一起读成字节，
// 中枢仍按原来的 multipart 表单接收，按内容验图。
async function desktopImage(file: File) {
  const boundary = "----Xuanwu" + crypto.getRandomValues(new Uint32Array(4)).join("-");
  const name = (file.name || "image." + file.type.slice(6)).replace(/["\r\n]/g, encodeURIComponent);
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${file.type || "application/octet-stream"}\r\n\r\n`;
  const body = await new Blob([head, file, `\r\n--${boundary}--\r\n`]).arrayBuffer();
  return { body, headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` } };
}

/** 一个附件的小卡：图看得到，文件看得到类型和名字。 */
function thumb(name: string, look?: string): Kid[] {
  return [look ? tag("img", "", { src: look, alt: name }) : tag("span", "lab-file", {}, icon("file-text", 16), tag("span", "ds-mono-label", {}, /\.([^.]{1,5})$/.exec(name)?.[1] ?? t("files"))), tag("span", "lab-pick-name", {}, name)];
}

export function fileLink(file: { id: string; name: string; kind?: "image" | "file" }): HTMLElement {
  const href = `/api/file/${encodeURIComponent(file.id)}`;
  return tag("a", "lab-pick", { href, target: "_blank", rel: "noopener", title: file.name }, ...thumb(file.name, file.kind === "file" ? undefined : href));
}

/** 对话和新建 Issue 各用一份，选中就传。删掉或关闭后，迟到的回音不再更新预览。 */
export function uploads(options: { report(text: string): void; imagesOnly?: boolean; changed?(pending: boolean, problem?: string): void }) {
  const { imagesOnly } = options;
  const picks = tag("div", "lab-picks", { "aria-label": imagesOnly ? t("images") : t("attachments"), hidden: "" });
  const picker = tag("input", "", { type: "file", multiple: "", hidden: "", ...(imagesOnly ? { accept: IMAGES.join(",") } : {}) });
  let drafts: Draft[] = [];

  function paint(): void {
    picks.hidden = !drafts.length;
    picks.replaceChildren(...drafts.map(draft => {
      const off = tag("button", "ds-icon-btn", { type: "button", "aria-label": t("removeFile", draft.name) }, icon("x", 13));
      off.onclick = () => drop(draft);
      return tag("div", "lab-pick", { title: draft.problem ?? draft.name, "data-state": draft.problem ? "error" : draft.id ? "ready" : "sending" }, ...thumb(draft.problem ?? draft.name, draft.look), off);
    }));
    options.changed?.(drafts.some(one => !one.id && !one.problem), drafts.find(one => one.problem)?.problem);
  }

  function drop(...removed: Draft[]): void {
    for (const draft of removed) {
      draft.cut.abort();
      if (draft.look?.startsWith("blob:")) URL.revokeObjectURL(draft.look);
    }
    drafts = drafts.filter(one => !removed.includes(one));
    paint();
  }

  async function send(draft: Draft, file: File): Promise<void> {
    try {
      let payload: RequestInit;
      if (imagesOnly && location.protocol === "mygo:") payload = await desktopImage(file);
      else {
        const body = new FormData();
        body.append("file", file);
        payload = { body };
      }
      if (draft.cut.signal.aborted) return;
      const response = await fetch("/api/upload", { method: "POST", ...payload, signal: draft.cut.signal });
      const answer = await response.json() as { id?: string; kind?: string; error?: string };
      if (!response.ok || !answer.id) draft.problem = answer.error ?? t("uploadFailed");
      else if (imagesOnly && answer.kind !== "image") draft.problem = t("invalidImage");
      else draft.id = answer.id;
    } catch { draft.problem = t("uploadFailed"); }
    if (!draft.cut.signal.aborted) paint();
  }

  function add(files: Iterable<File>): void {
    const room = 10 - drafts.length;
    const list = [...files];
    if (list.length > room) options.report(imagesOnly ? t("imageLimit") : t("fileLimit"));
    for (const file of list.slice(0, room)) {
      const image = IMAGES.includes(file.type) || (!file.type && /\.(png|jpe?g|gif|webp)$/i.test(file.name));
      const draft: Draft = { name: file.name, cut: new AbortController(), look: image ? URL.createObjectURL(file) : undefined };
      drafts.push(draft);
      if (imagesOnly && !image) draft.problem = t("imageTypes");
      else if (imagesOnly && file.size > 50 * 1024 * 1024) draft.problem = t("imageTooLarge");
      else void send(draft, file);
    }
    paint();
  }
  /** 对话里已经上传过的文件沿用原编号，不再下载、上传一遍。 */
  function reuse({ id, name, kind }: { id: string; name: string; kind: "image" | "file" }) {
    if (drafts.some(one => one.id === id)) return;
    if (imagesOnly && kind !== "image") return options.report(t("invalidImage"));
    if (drafts.length >= 10) return options.report(imagesOnly ? t("imageLimit") : t("fileLimit"));
    drafts.push({ id, name, cut: new AbortController(), look: kind === "image" ? "/api/file/" + encodeURIComponent(id) : undefined });
    paint();
  }
  function paste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data) return;
    const files = data.files.length ? data.files : [...data.items].map(item => item.getAsFile()).filter((file): file is File => !!file);
    if (files.length) { event.preventDefault(); add(files); }
  }
  picker.onchange = () => { add(picker.files ?? []); picker.value = ""; };
  function localize() {
    picks.ariaLabel = imagesOnly ? t("images") : t("attachments");
    paint();
  }
  return { picks, picker, localize, add, reuse, paste, drop, get drafts() { return drafts.slice(); } };
}
