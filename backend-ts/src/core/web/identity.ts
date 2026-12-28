/** 沿用玄武的龟甲标志。 */
function svg<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}
export function brandMark() {
  const mark = svg("svg", { viewBox: "22 20 64 68", "aria-hidden": "true", class: "lab-mark" });
  mark.append(svg("path", {
    d: "M54 24L79.98 39L79.98 69L54 84L28.02 69L28.02 39ZM54 42L64.39 48L64.39 60L54 66L43.61 60L43.61 48ZM54 42L54 24M64.39 48L79.98 39M64.39 60L79.98 69M54 66L54 84M43.61 60L28.02 69M43.61 48L28.02 39",
    fill: "none", stroke: "currentColor", "stroke-width": 4.5, "stroke-linejoin": "round",
  }), svg("circle", { cx: 54, cy: 54, r: 4.5, fill: "currentColor" }));
  return mark;
}
