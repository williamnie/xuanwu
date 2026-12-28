/// <reference lib="dom" />
import type { ProjectRow } from "../packages/projects/projects.ts";
import { icon, tag } from "./dom.ts";
import { t, zh } from "./i18n.ts";

// remote 是 Git 地址。执行电脑以登记的工作目录为准，同一台电脑只列一次。
function locations({ places, place }: ProjectRow) {
  const machines = [...new Set(places.map(row => row.machine))];
  const preferred = place && places.some(row => row.machine === place.machine && row.path === place.path) ? place.machine : null;
  return machines.map(machine => {
    const label = machine === zh.localMachine ? t("localMachine") : t("remoteMachine", machine);
    return machines.length > 1 && preferred === machine ? t("defaultMachine", label) : label;
  }).join(t("listSeparator")) || t("noFolder");
}

export function issueProject(projects: ProjectRow[], current: string | undefined, changed: () => void) {
  const choices = projects.map(one => ({ value: one.name, name: one.name, location: locations(one) }));
  choices.push({ value: "", name: t("manualPath"), location: "" });
  let selected = choices.findIndex(one => one.value === current);
  if (selected < 0) selected = choices.length - 1;
  let active = selected;
  const label = tag("span", "ds-mono-label", { id: "lab-project-label" }, t("projects"));
  const trigger = tag("button", "ds-input", { type: "button", role: "combobox", "aria-labelledby": label.id,
    "aria-controls": "lab-project-options", "aria-expanded": "false" });
  const menu = tag("div", "lab-mention", { role: "listbox", id: "lab-project-options", "aria-labelledby": label.id });
  menu.hidden = true;
  const root = tag("div", "lab-field lab-issue-project", {}, label, trigger, menu);
  function content(index: number) {
    const { name, location } = choices[index];
    return [tag("strong", "", {}, name), tag("span", "lab-note", {}, location)];
  }
  const rows = choices.map((_, i) => {
    const row = tag("div", "lab-mention-row", { role: "option", id: `lab-project-${i}` }, ...content(i));
    row.onmousedown = event => event.preventDefault();
    row.onclick = () => choose(i);
    return row;
  });
  menu.append(...rows);
  function paint() {
    trigger.replaceChildren(...content(selected), icon("chevron-down", 14));
    rows.forEach((row, i) => row.setAttribute("aria-selected", String(selected === i)));
  }
  function highlight(index: number) {
    rows[active].removeAttribute("data-active");
    active = index;
    rows[active].setAttribute("data-active", "");
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-activedescendant", rows[active].id);
    rows[active].scrollIntoView({ block: "nearest" });
  }
  function close() {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
  }
  function choose(index: number) {
    close();
    if (selected === index) return;
    selected = index;
    paint();
    changed();
  }
  trigger.onclick = () => {
    trigger.focus({ preventScroll: true });
    if (menu.hidden) highlight(selected);
    else close();
  };
  trigger.onblur = close;
  trigger.onkeydown = event => {
    if (event.isComposing) return;
    const { key } = event;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      highlight(menu.hidden ? selected : (active + step + rows.length) % rows.length);
    } else if (key === "Home" || key === "End") highlight(key === "Home" ? 0 : rows.length - 1);
    else if (menu.hidden) return;
    else if (key === "Enter" || key === " ") choose(active);
    else if (key === "Escape") close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  paint();
  return { root, get value() { return choices[selected].value; } };
}
