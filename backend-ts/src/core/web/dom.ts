/// <reference lib="dom" />
import { t, locale } from "./i18n.ts";
import { qr } from "./qr.ts";
export type Kid = Node | string | null | undefined | false;
export type { State } from "./state.ts";

/** 造一个元素。文字一律当文字放进去，别人写的内容不会变成网页。 */
export function tag<K extends keyof HTMLElementTagNameMap>(name: K, className = "", attributes: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(name);
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...kids.filter((kid): kid is Node | string => !!kid));
  return node;
}

/** lucide 1.16 的原图，线宽 2。 */
const PATHS: Record<string, Array<[string, Record<string, string>]>> = {
  plus: [["path", { d: "M5 12h14M12 5v14" }]],
  send: [["path", { d: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" }], ["path", { d: "m21.854 2.147-10.94 10.939" }]],
  x: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],
  check: [["path", { d: "M20 6 9 17l-5-5" }]],
  sun: [["circle", { cx: "12", cy: "12", r: "4" }], ...["M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41", "M2 12h2", "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41"].map(d => ["path", { d }] as [string, Record<string, string>])],
  moon: [["path", { d: "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" }]],
  "fast-forward": [["path", { d: "M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z" }], ["path", { d: "M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z" }]],
  pause: [["rect", { x: "14", y: "3", width: "5", height: "18", rx: "1" }], ["rect", { x: "5", y: "3", width: "5", height: "18", rx: "1" }]],
  play: [["path", { d: "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" }]],
  "circle-stop": [["circle", { cx: "12", cy: "12", r: "10" }], ["rect", { x: "9", y: "9", width: "6", height: "6", rx: "1" }]],
  paperclip: [["path", { d: "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551" }]],
  "file-text": [["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }], ...["M14 2v5a1 1 0 0 0 1 1h5", "M10 9H8", "M16 13H8", "M16 17H8"].map(d => ["path", { d }] as [string, Record<string, string>])],
  "message-square": [["path", { d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" }]],
};
export function icon(name: string, size: 13 | 14 | 15 | 16 | 34): SVGSVGElement {
  const make = <K extends keyof SVGElementTagNameMap>(kind: K, attributes: Record<string, string>) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", kind);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const svg = make("svg", { width: String(size), height: String(size), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
  svg.append(...(PATHS[name] ?? []).map(([kind, attributes]) => make(kind as "path", attributes)));
  return svg;
}

/** 按下去先变灰，免得连点两次。 */
export function button(text: string, act: () => Promise<unknown>, more: { icon?: string; danger?: boolean; small?: boolean; off?: boolean; title?: string } = {}): HTMLButtonElement {
  const node = tag("button", `ds-btn${more.small ? " ds-btn--sm" : ""}${more.danger ? " ds-btn--danger" : ""}`, { type: "button", ...(more.title ? { title: more.title } : {}) }, more.icon ? icon(more.icon, 13) : null, text);
  node.disabled = !!more.off;
  node.onclick = async () => { node.disabled = true; await act(); node.disabled = !!more.off; };
  return node;
}
export const note = (text: string) => tag("p", "lab-note", {}, text);

/** 回话里常见的几样：加粗、代码、代码块、列表、小标题。别的照原样。 */
export function prose(text: string): HTMLElement {
  const inline = (line: string): Kid[] => line.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map(part =>
    part.startsWith("**") && part.length > 4 ? tag("strong", "", {}, part.slice(2, -2)) : part.startsWith("`") && part.length > 2 ? tag("code", "", {}, part.slice(1, -1)) : part);
  const box = tag("div", "lab-prose");
  let list: HTMLElement | undefined, block: string[] | undefined;
  const close = () => { if (block) box.append(tag("pre", "lab-code lab-code--lines", {}, block.join("\n"))); block = undefined; };
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) { if (block) close(); else { block = []; list = undefined; } continue; }
    if (block) { block.push(line); continue; }
    const item = /^\s*(?:[-*]|(\d+)[.、])\s+(.*)$/.exec(line);
    if (item) {
      const kind = item[1] ? "ol" : "ul";
      if (list?.localName !== kind) box.append(list = tag(kind, "", item[1] ? { start: item[1] } : {}));
      list.append(tag("li", "", {}, ...inline(item[2])));
      continue;
    }
    list = undefined;
    if (line.trim()) box.append(tag("p", "", {}, ...inline(line.replace(/^#{1,4}\s+/, ""))));
  }
  close();
  return box;
}

export const clockText = (at: number, seconds = false) => new Date(at).toLocaleTimeString(locale(), {
  hour: "numeric", minute: "2-digit", second: seconds ? "2-digit" : undefined,
});
export const dayText = (at: number) => new Date(at).toLocaleDateString(locale(), {
  month: "short", day: "numeric", weekday: "short",
});

export function qrCode(text: string): SVGSVGElement {
  const cells = qr(text);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `-4 -4 ${cells.length + 8} ${cells.length + 8}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", cells.flatMap((line, y) => line.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join(""));
  svg.append(path);
  return svg;
}

export const section = (title: string, rows: HTMLElement[], empty: string) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...(rows.length ? rows : [note(empty)]));
export const row = (title: string, details: Kid[], actions: HTMLElement[] = [], faint = false) =>
  tag("div", faint ? "lab-row lab-row--faint" : "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, title), ...details), ...actions);
export const code = (text: string) => tag("pre", "lab-code lab-code--lines", {}, text);

const painted = new WeakMap<HTMLElement, string>();
/** 内容没变就不重画，免得点到一半按钮没了。 */
export function paint(where: HTMLElement, data: unknown, draw: () => Kid[]): boolean {
  const text = locale() + JSON.stringify(data);
  if (painted.get(where) === text) return false;
  painted.set(where, text);
  where.replaceChildren(...draw().filter((kid): kid is Node | string => !!kid));
  return true;
}

/** 点“改”以后，那一条换成输入框。 */
export function editor(id: string, title: string, value: string, rows: number, save: (text: string) => Promise<boolean>, done: () => void): HTMLElement {
  const box = tag("textarea", "ds-textarea", { rows: String(rows), "aria-label": title });
  box.value = value;
  box.dataset.edit = id;
  return tag("div", "lab-field", {}, box, tag("div", "lab-actions", {},
    button(t("save"), async () => { if (await save(box.value)) done(); }, { icon: "check", small: true }), button(t("cancel"), async () => done(), { icon: "x", small: true })));
}
