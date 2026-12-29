/// <reference lib="dom" />
import { t, locale } from "./i18n.ts";
import { renderMarkdown } from "../../../../desktop/pet/web/markdown.js";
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
  "search": [["path",{"d": "m21 21-4.34-4.34"}],["circle",{"cx": "11", "cy": "11", "r": "8"}]],
  "panel-left": [["rect",{"width": "18", "height": "18", "x": "3", "y": "3", "rx": "2"}],["path",{"d": "M9 3v18"}]],
  "panel-right": [["rect",{"width": "18", "height": "18", "x": "3", "y": "3", "rx": "2"}],["path",{"d": "M15 3v18"}]],
  "monitor": [["rect",{"width": "20","height": "14","x": "2","y": "3","rx": "2"}],["line",{"x1": "8","x2": "16","y1": "21","y2": "21"}],["line",{"x1": "12","x2": "12","y1": "17","y2": "21"}]],
  "cloud": [["path",{"d": "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"}]],
  "asterisk": [["path",{"d": "M12 6v12"}],["path",{"d": "M17.196 9 6.804 15"}],["path",{"d": "m6.804 9 10.392 6"}]],
  "pi": [["line",{"x1": "9","x2": "9","y1": "4","y2": "20"}],["path",{"d": "M4 7c0-1.7 1.3-3 3-3h13"}],["path",{"d": "M18 20c-1.7 0-3-1.3-3-3V4"}]],
  "orbit": [["path",{"d": "M20.341 6.484A10 10 0 0 1 10.266 21.85"}],["path",{"d": "M3.659 17.516A10 10 0 0 1 13.74 2.152"}],["circle",{"cx": "12","cy": "12","r": "3"}],["circle",{"cx": "19","cy": "5","r": "2"}],["circle",{"cx": "5","cy": "19","r": "2"}]],
  "arrow-down": [["path",{"d": "M12 5v14"}],["path",{"d": "m19 12-7 7-7-7"}]],
  "copy": [["rect",{"width": "14","height": "14","x": "8","y": "8","rx": "2","ry": "2"}],["path",{"d": "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"}]],
  "quote": [["path",{"d": "M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"}],["path",{"d": "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"}]],
  "git-branch": [["path",{"d": "M15 6a9 9 0 0 0-9 9V3"}],["circle",{"cx": "18","cy": "6","r": "3"}],["circle",{"cx": "6","cy": "18","r": "3"}]],
  "ellipsis": [["circle",{"cx": "12","cy": "12","r": "1"}],["circle",{"cx": "19","cy": "12","r": "1"}],["circle",{"cx": "5","cy": "12","r": "1"}]],
  "shield-check": [["path",{"d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"}],["path",{"d": "m9 12 2 2 4-4"}]],
  "code-xml": [["path",{"d": "m18 16 4-4-4-4"}],["path",{"d": "m6 8-4 4 4 4"}],["path",{"d": "m14.5 4-5 16"}]],
  "chevron-down": [["path",{"d": "m6 9 6 6 6-6"}]],
  "list-filter": [["path",{"d": "M3 6h18"}],["path",{"d": "M7 12h10"}],["path",{"d": "M10 18h4"}]],
  "menu": [["path",{"d": "M4 5h16"}],["path",{"d": "M4 12h16"}],["path",{"d": "M4 19h16"}]],
  "inbox": [["polyline",{"points": "22 12 16 12 14 15 10 15 8 12 2 12"}],["path",{"d": "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"}]],
  "message-circle": [["path",{"d": "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"}]],
  "columns-3": [["rect",{"width": "18", "height": "18", "x": "3", "y": "3", "rx": "2"}],["path",{"d": "M9 3v18"}],["path",{"d": "M15 3v18"}]],
  "folder": [["path",{"d": "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"}]],
  "list-checks": [["path",{"d": "M13 5h8"}],["path",{"d": "M13 12h8"}],["path",{"d": "M13 19h8"}],["path",{"d": "m3 17 2 2 4-4"}],["path",{"d": "m3 7 2 2 4-4"}]],
  "arrow-up": [["path",{"d": "m5 12 7-7 7 7"}],["path",{"d": "M12 19V5"}]],
  "at-sign": [["circle",{"cx": "12", "cy": "12", "r": "4"}],["path",{"d": "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"}]],
  "arrow-left": [["path",{"d": "m12 19-7-7 7-7"}],["path",{"d": "M19 12H5"}]],
  "circle-check": [["circle",{"cx": "12", "cy": "12", "r": "10"}],["path",{"d": "m9 12 2 2 4-4"}]],
  "clock-3": [["circle",{"cx": "12", "cy": "12", "r": "10"}],["path",{"d": "M12 6v6h4"}]],
  "loader": [["path",{"d": "M12 2v4"}],["path",{"d": "m16.2 7.8 2.9-2.9"}],["path",{"d": "M18 12h4"}],["path",{"d": "m16.2 16.2 2.9 2.9"}],["path",{"d": "M12 18v4"}],["path",{"d": "m4.9 19.1 2.9-2.9"}],["path",{"d": "M2 12h4"}],["path",{"d": "m4.9 4.9 2.9 2.9"}]],
  "square": [["rect",{"width": "18", "height": "18", "x": "3", "y": "3", "rx": "2"}]],
  zap: [["path", { d: "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" }]],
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
  "chevron-right": [["path", { d: "m9 18 6-6-6-6" }]],
  "chevron-up": [["path", { d: "m18 15-6-6-6 6" }]],
  "arrow-right": [["path", { d: "M5 12h14" }], ["path", { d: "m12 5 7 7-7 7" }]],
  "maximize-2": [["path", { d: "M15 3h6v6" }], ["path", { d: "m21 3-7 7" }], ["path", { d: "m3 21 7-7" }], ["path", { d: "M9 21H3v-6" }]],
  "square-terminal": [["path", { d: "m7 11 2-2-2-2" }], ["path", { d: "M11 13h4" }], ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }]],
  "minimize-2": [["path", { d: "m14 10 7-7" }], ["path", { d: "M20 10h-6V4" }], ["path", { d: "m3 21 7-7" }], ["path", { d: "M4 14h6v6" }]],
  "message-circle-more": [["path", { d: "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" }], ["path", { d: "M8 12h.01" }], ["path", { d: "M12 12h.01" }], ["path", { d: "M16 12h.01" }]],
  "layout-dashboard": [["rect", { width: "7", height: "9", x: "3", y: "3", rx: "1" }], ["rect", { width: "7", height: "5", x: "14", y: "3", rx: "1" }], ["rect", { width: "7", height: "9", x: "14", y: "12", rx: "1" }], ["rect", { width: "7", height: "5", x: "3", y: "16", rx: "1" }]],
  "square-kanban": [["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }], ["path", { d: "M8 7v7" }], ["path", { d: "M12 7v4" }], ["path", { d: "M16 7v9" }]],
  "folder-git-2": [["path", { d: "M18 19a5 5 0 0 1-5-5v8" }], ["path", { d: "M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5" }], ["circle", { cx: "13", cy: "12", r: "2" }], ["circle", { cx: "20", cy: "19", r: "2" }]],
  "notebook-text": [...["M2 6h4", "M2 10h4", "M2 14h4", "M2 18h4", "M9.5 8h5", "M9.5 12H16", "M9.5 16H14"].map(d => ["path", { d }] as [string, Record<string, string>]), ["rect", { width: "16", height: "20", x: "4", y: "2", rx: "2" }]],
  settings: [["path", { d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" }], ["circle", { cx: "12", cy: "12", r: "3" }]],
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
let panelId = 0;
/** 卡片里的展开操作使用普通按钮。收起保留输入，按 Esc 回到刚才的按钮。 */
export function panelButton(label: string, glyph: string, panel: HTMLElement, open: () => void) {
  const id = `lab-options-${++panelId}`;
  panel.setAttribute("id", id);
  panel.hidden = true;
  const trigger = tag("button", "ds-btn ds-btn--sm", { type: "button", "aria-expanded": "false", "aria-controls": id }, icon(glyph, 13), label);
  function close() {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  trigger.onclick = () => {
    if (!panel.hidden) return close();
    trigger.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    open();
  };
  panel.onkeydown = event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
    trigger.focus();
  };
  return { trigger, panel, close };
}

export const note = (text: string) => tag("p", "lab-note", {}, text);

export function prose(text: string): HTMLElement {
  const box = tag("div", "lab-prose");
  renderMarkdown(box, text);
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

/** 等主人的一张卡：第一行是大白话，后面跟着的是原文和命令。 */
export function requestCard(ref: string, tone: string, kind: string, title: string, details: Kid[], actions: Kid[]): HTMLElement {
  const [first, ...rest] = title.split("\n");
  return tag("article", "ds-request-card", { "data-tone": tone, "data-ref": ref },
    tag("span", "dot"), tag("div", "", {}, tag("div", "kind", {}, `${kind} · ${ref}`), tag("div", "title", {}, first), rest.length ? code(rest.join("\n")) : null, ...details), tag("div", "actions", {}, ...actions));
}

/** 玄武在跟主人说话，按钮跟在话后面。要做的动作原样写在话下面。 */
export function spokenCard(ref: string, said: string, exact: string, details: Kid[], actions: Kid[]): HTMLElement {
  return tag("article", "ds-request-card lab-spoken", { "data-ref": ref },
    tag("span", "dot"), tag("div", "", {}, tag("div", "kind", {}, t("brand")), tag("div", "title", {}, said), exact ? code(exact) : null, ...details), tag("div", "actions", {}, ...actions));
}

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
