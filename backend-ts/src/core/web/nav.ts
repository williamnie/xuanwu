/// <reference lib="dom" />
import type { Board } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { localize, numberText, t } from "./i18n.ts";
import { icon, type Kid, note, paint, tag } from "./dom.ts";
import { brandMark } from "./identity.ts";
import { workspaceMatches } from "./workspace.ts";

export interface Place { id: string; text: string; icon: string; count?: number }

export function sidebar(tools: { go(id: string): void; searchTalk(query: string): void; brand: HTMLElement; status: HTMLElement; stopAll: HTMLElement; theme: HTMLElement; trial: Kid[] }) {
  const views = tag("nav", "lab-views", { id: "lab-views" }), set = tag("div", "lab-nav-set");
  const toggle = tag("button", "ds-icon-btn lab-toggle", { type: "button", "aria-controls": views.id });
  const find = tag("button", "ds-icon-btn lab-search", { type: "button", "aria-haspopup": "dialog" }, icon("search", 16));
  const query = tag("input", "ds-input", { type: "search", maxlength: "200" });
  const close = tag("button", "ds-icon-btn", { type: "button" }, icon("x", 16));
  const hits = tag("div", "lab-matches"), talk = tag("button", "ds-nav-item lab-nav-item", { type: "button" });
  const dialog = tag("dialog", "lab-issue-dialog lab-work-search", {}, tag("div", "lab-query", {}, query, close), hits, talk);
  const root = tag("header", "lab-nav", {},
    tag("div", "lab-nav-head", {}, tag("div", "lab-wordmark", {}, tag("div", "lab-brand", {}, brandMark(), tools.brand), find, toggle),
      tag("div", "lab-nav-now", {}, tools.status, tools.stopAll), ...tools.trial),
    views, tag("div", "lab-nav-foot", {}, set, tools.theme), dialog);
  const narrow = matchMedia("(max-width: 980px)");
  let folded = false, open = false, quiet = false;
  let issues: Board["issues"] = [], projects: ProjectsView["projects"] = [];

  function sync() {
    const expanded = narrow.matches ? open : !folded;
    views.hidden = quiet || !expanded;
    root.classList.toggle("lab-folded", !quiet && !narrow.matches && folded);
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.title = toggle.ariaLabel = t(expanded ? "workClose" : "workOpen");
    toggle.replaceChildren(icon(narrow.matches ? open ? "x" : "menu" : "panel-left", 16));
  }
  function dismiss() { if (open) { open = false; sync(); } }
  narrow.onchange = () => { open = false; sync(); };
  toggle.onclick = () => { if (narrow.matches) open = !open; else folded = !folded; sync(); };
  document.addEventListener("pointerdown", event => { if (!root.contains(event.target as Node)) dismiss(); });
  root.addEventListener("focusout", event => { if (event.relatedTarget && !root.contains(event.relatedTarget as Node)) dismiss(); });
  const select = (id: string) => { dialog.close(); dismiss(); tools.go(id); };
  function results() {
    const matches = workspaceMatches(query.value, issues, projects);
    hits.replaceChildren(...matches.map(({ path, title, meta }) => {
      const hit = tag("button", "ds-nav-item", { type: "button" }, tag("span", "t", {}, title), note(meta || t("projects")));
      hit.onclick = () => select(path);
      return hit;
    }));
    if (!matches.length) hits.append(note(t("noMatches")));
  }
  function search() {
    if (quiet || !root.isConnected || root.closest("[hidden]") || document.querySelector('dialog[open], [aria-modal="true"]')) return;
    query.value = "";
    results();
    dialog.showModal();
    query.focus();
  }
  document.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented || !root.isConnected) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !quiet) { event.preventDefault(); search(); }
    if (event.key === "Escape" && open && !dialog.open) { dismiss(); toggle.focus(); }
  });
  query.oninput = results;
  query.onkeydown = event => { if (event.key === "Enter" && !event.isComposing) (hits.querySelector("button") ?? talk).click(); };
  close.onclick = () => dialog.close();
  talk.onclick = () => { dialog.close(); dismiss(); tools.searchTalk(query.value); };
  find.onclick = () => { dismiss(); search(); };
  localize(() => {
    sync();
    dialog.ariaLabel = query.placeholder = query.ariaLabel = t("searchWork");
    close.title = close.ariaLabel = t("close");
    find.ariaLabel = t("search");
    find.title = t("search") + (navigator.platform.startsWith("Mac") ? " (⌘ K)" : " (Ctrl K)");
    talk.replaceChildren(icon("message-circle", 16), t("workSearchTalk"));
  });
  const item = (one: Place, active: boolean, extra?: Kid) => {
    const node = tag("button", "ds-nav-item lab-nav-item" + (active ? " active" : ""), { type: "button", title: one.text, "aria-label": one.text, ...(active ? { "aria-current": "page" } : {}) },
      icon(one.icon, 16), tag("span", "t", {}, one.text), extra);
    node.onclick = () => select(one.id);
    return node;
  };
  return {
    root,
    show(active: string, places: Place[], settings: Place & { attention: boolean }, board?: Board, registered?: ProjectsView) {
      issues = board?.issues ?? [];
      projects = registered?.projects ?? [];
      if (dialog.open) results();
      const visible = projects.filter(one => !one.hidden);
      const selected = visible.find(one => active === "projects/" + one.id);
      const recent = visible.slice(0, 5);
      if (selected && !recent.includes(selected)) recent[4] = selected;
      const shortcuts = recent.map(({ id, name }) => ({ id: "projects/" + id, text: name, icon: "folder" }));
      const group = places.find(one => one.id === "projects");
      paint(views, [active, places, shortcuts], () => [...places.filter(one => one !== group).map(one => item(one, active === one.id,
        one.count ? tag("span", "lab-badge", { title: t("waitingForYou", one.count) }, numberText(one.count)) : null)),
        group && tag("div", "lab-nav-projects", {},
          tag("div", "lab-project-label", {}, tag("span", "", {}, t("projects")), item({ ...group, text: t("allProjects"), icon: "chevron-right" }, active === group.id)),
          ...shortcuts.map(one => item(one, active === one.id)))]);
      paint(set, [active === settings.id, settings], () => [item(settings, active === settings.id, settings.attention && tag("span", "lab-dot", { role: "img", "aria-label": t("attention") }))]);
    },
    quiet(on: boolean) {
      if (quiet === on) return;
      quiet = on;
      if (on) { dialog.close(); open = false; }
      set.hidden = tools.stopAll.hidden = find.hidden = toggle.hidden = on;
      sync();
    },
  };
}
