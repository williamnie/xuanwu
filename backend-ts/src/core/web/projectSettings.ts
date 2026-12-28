/// <reference lib="dom" />
import type { ProjectDetail, ProjectRow, ProjectsView } from "../packages/projects/projects.ts";
import { button, icon, note, paint, tag } from "./dom.ts";
import { machineName, t } from "./i18n.ts";
import { projectEditor, type ProjectTools } from "./projects.ts";
import { addProject, type AddProject } from "./addProject.ts";
import { executionDefaults } from "./executionDefaults.ts";
import { projectLinks } from "./projectScope.ts";

/** 项目只在设置里管理。列表保留筛选，详情用独立地址，方便直接打开和返回。 */
export function projectSettings(tools: ProjectTools & { go(path: string): void; add: AddProject; saveDefaults: Parameters<typeof executionDefaults>[0] }) {
  const editor = projectEditor(tools), execution = executionDefaults(tools.saveDefaults);
  const search = tag("input", "ds-input", { type: "search", maxlength: "200" });
  const filters = tag("div", "lab-actions"), rows = tag("div"), title = tag("h1");
  const add = tag("button", "ds-btn ds-btn--primary", { type: "button" });
  const compatibility = note("");
  const directory = tag("section", "lab-section", {}, tag("header", "lab-project-head", {}, title, add), compatibility, filters, rows);
  const head = tag("header", "lab-section"), status = tag("div", "lab-actions", { role: "status" });
  const details = tag("div", "lab-project-detail", {}, head, status, execution.root, editor.settings, editor.profile);
  const root = tag("div", "lab-project-settings", {}, directory, details);
  let view: ProjectsView, current: ProjectRow | undefined, showHidden = false;
  let real = true;
  add.onclick = () => addProject(view, real, tools.add, id => {
    search.value = "";
    tools.go("settings/projects/" + id);
  });
  let detail: ProjectDetail | undefined, failed = false, ticket = 0;

  function drawList() {
    const hidden = view.projects.filter(one => one.hidden).length;
    title.textContent = t("projects");
    add.replaceChildren(icon("plus", 14), t("addProject"));
    add.hidden = !view.canAddWithDefaults;
    compatibility.hidden = !add.hidden;
    compatibility.textContent = t("projectHubUpdate");
    search.placeholder = search.ariaLabel = t("spaceFind");
    paint(filters, [hidden, showHidden], () => [search, hidden ? button(showHidden ? t("hideHidden") : t("showHidden", hidden),
      async () => { showHidden = !showHidden; drawList(); }) : null]);
    const q = search.value.trim().toLowerCase();
    const found = view.projects.filter(one => (showHidden || !one.hidden) &&
      [one.name, ...one.aliases, ...one.places.map(place => place.path)].some(value => value.toLowerCase().includes(q)));
    paint(rows, [found, !!q, hidden, view.agents], () => found.length ? found.map(one => {
      const place = one.place ?? (one.places.length === 1 ? one.places[0] : undefined);
      const location = place ? machineName(place.machine) + " · " + place.path : one.places.length ? t("chooseDefault") : t("noFolder");
      const agent = view.agents.find(row => row.id === one.agent)?.name ?? one.agent;
      const defaults = [agent, one.model, one.effort, one.speed].filter(Boolean).join(" · ");
      const open = tag("button", "lab-project-open", { type: "button" }, icon("folder", 16),
        tag("span", "", {}, tag("strong", "", {}, one.name), note(location), defaults && note(defaults), one.hints ? note(t("suggestions", one.hints)) : null),
        icon("chevron-right", 16));
      open.onclick = () => tools.go("settings/projects/" + one.id);
      return tag("div", "lab-project-row", {}, open,
        one.hidden ? button(t("showAgain"), () => tools.send({ act: "set", project: one.id, set: { hidden: false } })) : null);
    }) : [note(q || hidden ? t("noMatches") : t("noProjects"))]);
  }
  search.oninput = drawList;

  function drawDetail() {
    const one = current;
    const links = one ? projectLinks(one.remote, detail?.card.envs?.text) : [];
    paint(head, [one?.id, one?.name, one?.hidden, links], () => [
      button(t("allProjects"), async () => tools.go("settings/projects"), { icon: "arrow-left", small: true }),
      tag("h1", "", {}, one?.name ?? t("spaceMissing")), one?.hidden && note(t("hidden")),
      links.length > 0 && tag("div", "lab-actions", {}, tag("span", "lab-note", {}, t("spaceLinks")),
        ...links.map(link => tag("a", "lab-home-link", { href: link.href, title: link.href, target: "_blank", rel: "noopener noreferrer" }, link.label, icon("arrow-right", 13)))),
    ]);
    execution.root.hidden = editor.settings.hidden = editor.profile.hidden = !one;
    status.hidden = !failed || !one;
    if (!one) return;
    if (failed) status.replaceChildren(note(t("spaceLoadFailed")), button(t("retry"), async () => load(one)));
    execution.show(view, one);
    editor.show(view, one.id, detail, failed);
  }

  async function load(one: ProjectRow) {
    const mine = ++ticket;
    failed = false;
    drawDetail();
    const got = await tools.detail(one.id).catch(() => undefined);
    if (mine !== ticket || current?.id !== one.id) return;
    detail = got;
    failed = !got;
    drawDetail();
  }
  return { root, show(next: ProjectsView, path: string, live: boolean) {
    real = live;
    const id = /^settings\/projects\/([1-9]\d*)$/.exec(path)?.[1];
    const previous = current, wasList = !directory.hidden;
    view = next;
    current = id ? view.projects.find(one => String(one.id) === id) : undefined;
    const changed = previous?.id !== current?.id || wasList === !!id;
    if (changed) { ticket++; detail = undefined; failed = false; }
    directory.hidden = !!id;
    details.hidden = !id;
    if (!id) drawList();
    else if (current && (changed || current.noted !== previous?.noted || current.hints !== previous?.hints)) void load(current);
    else drawDetail();
    return changed;
  } };
}
