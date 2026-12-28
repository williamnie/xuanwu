/** 沿用玄武的龟甲标志。山水只画一次，随主题切换墨色。 */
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

export function landscape() {
  const scene = svg("svg", { viewBox: "0 0 240 170", fill: "currentColor", "aria-hidden": "true" });
  const fade = svg("linearGradient", { id: "lab-mist", x2: 0, y2: 1 });
  fade.append(svg("stop", { "stop-color": "currentColor" }), svg("stop", { offset: 1, "stop-color": "currentColor", "stop-opacity": 0 }));
  scene.append(fade, svg("circle", { cx: 154, cy: 45, r: 14, opacity: .17 }));
  const ranges = [
    [86,82,87,78,79,63,68,57,76,70,76,65,62,53,60,55,44,52,48,55,63],
    [72,84,74,76,64,59,67,82,80,90,86,88,81,79,69,72,61,68,78,69,60],
    [59,66,78,75,88,85,92,99,101,107,104,107,102,99,96,89,85,80,73,81,77],
    [89,86,93,99,99,106,112,114,116,120,119,119,113,108,104,95,87,87,79,70,65],
  ];
  let seed = 52;
  const jitter = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  ranges.forEach((ridge, layer) => {
    const trees: string[] = [];
    const points = Array.from({ length: 241 }, (_, x) => {
      const i = Math.min(19, Math.floor(x / 12));
      const y = ridge[i] + (ridge[i + 1] - ridge[i]) * (x / 12 - i) + jitter() * 2 + Math.sin(x * .72);
      if (layer > 1 && (x < 62 || x > 183) && jitter() > .54) {
        const height = Math.round(3 + jitter() * 11);
        trees.push(`M${x} ${Math.round(y + 3)}l2 0 -2 -${height} -2 ${height}Z`);
      }
      return `${x} ${Math.round(y)}`;
    });
    scene.append(svg("path", { fill: "url(#lab-mist)", opacity: .14 + layer * .07, d: `M${points.join("L")}V${124 + layer * 10}H0Z` }));
    if (trees.length) scene.append(svg("path", { opacity: .22, d: trees.join("") }));
  });
  const water = Array.from({ length: 42 }, () => `M${Math.round(jitter() * 230)} ${Math.round(121 + jitter() * 29)}h${Math.round(jitter() * 22)}`);
  scene.append(svg("path", { d: water.join(""), opacity: .15, stroke: "currentColor", "stroke-width": .6 }),
    svg("path", { d: "M81 38q4 -1 6 3q1 -4 6 -5M101 29q3 0 4 2q1 -3 4 -3M100 45q2 0 4 2q1 -3 4 -3", fill: "none", stroke: "currentColor", opacity: .6 }),
    svg("path", { d: "M91 129q16 2 26 -1l-4 4H96ZM104 128v-19l-9 16ZM106 116v11l6 -1Z", opacity: .75 }));
  return scene;
}
