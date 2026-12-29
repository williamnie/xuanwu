/// <reference lib="dom" />
import type { ProjectRow } from "../packages/projects/projects.ts";
import { tag } from "./dom.ts";
import { listbox } from "./listbox.ts";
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
  const label = tag("span", "ds-mono-label", { id: "lab-project-label" }, t("projects"));
  const picker = listbox("lab-project-options", { "aria-labelledby": label.id }, "ds-input",
    choices.map(one => one.value), selected, index => {
      const { name, location } = choices[index];
      return [tag("strong", "", {}, name), tag("span", "lab-note", {}, location)];
    }, changed);
  const root = tag("div", "lab-field lab-issue-project", {}, label, picker.trigger, picker.menu);
  return { root, get value() { return picker.value; } };
}
