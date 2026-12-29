/// <reference lib="dom" />
import { icon, tag } from "./dom.ts";

/** 焦点留在按钮上，方向键只移动高亮，确认后才改值。 */
export function listbox(
  id: string, label: Record<string, string>, className: string,
  values: string[], selected: number, content: (index: number, isTrigger: boolean) => HTMLElement[], changed: (value: string) => void,
) {
  let active = selected;
  const trigger = tag("button", className, { type: "button", role: "combobox", ...label,
    "aria-controls": id, "aria-expanded": "false" });
  const menu = tag("div", "lab-mention", { role: "listbox", id, ...label });
  menu.hidden = true;
  const rows = values.map((_, i) => {
    const row = tag("div", "lab-mention-row", { role: "option", id: `${id}-${i}` }, ...content(i, false), icon("check", 14));
    row.onmousedown = event => event.preventDefault();
    row.onclick = () => choose(i);
    return row;
  });
  menu.append(...rows);
  function paint() {
    trigger.replaceChildren(...content(selected, true), icon("chevron-down", 14));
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
    changed(values[selected]);
  }
  trigger.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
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
  return { trigger, menu, get value() { return values[selected]; } };
}
