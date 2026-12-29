import type { AppAgentSessionSummary as Session } from "../../../backend-ts/src/app/appSessionContract.ts";
import type { ProjectsView } from "../../../backend-ts/src/core/packages/projects/projects.ts";
import { tag, paint, note, icon } from "../../../backend-ts/src/core/web/dom.ts";
import { bindButton, ui } from "./ui.ts";
import { locale, localize, machineName, t } from "../../../backend-ts/src/core/web/i18n.ts";
import { action, mini, spacer, type Go } from "./views.ts";
import { newSessionLabel, type StartGroup } from "./agentStart.ts";
import {
  agentIcon,
  agentName,
  groupKey,
  groupsFor,
  machineOf,
  machineOptions,
  shortAge,
  sourceOf,
  targetOf,
} from "./agentList.ts";

export function popup(trigger: HTMLButtonElement, panel: HTMLElement) {
  const wrap = tag("div", "agent-popup", {}, trigger, panel);
  function toggle(open: boolean) {
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) (panel.querySelector<HTMLElement>("[aria-pressed=true]") ?? panel.querySelector("button"))?.focus();
  }
  toggle(false);
  trigger.onclick = () => toggle(!!panel.hidden);
  wrap.onkeydown = (e) => {
    if (panel.hidden) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      toggle(false);
      trigger.focus();
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const items = Array.from(panel.querySelectorAll("button")).filter((item) => !item.disabled && !item.closest("[hidden]"));
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(i + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
    }
  };
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !wrap.contains(e.target as Node)) toggle(false);
  });
  wrap.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !wrap.contains(e.relatedTarget as Node)) toggle(false);
  });
  return { wrap, close: () => toggle(false) };
}

export function agentSidebar(
  go: Go, projects: () => ProjectsView | undefined, unread: ReadonlyMap<string, number>,
  start: (group?: StartGroup) => void,
) {
  let project = "",
    machine = "",
    picked = "",
    failed = false,
    sessions: Session[] | undefined;
  const folded = new Set<string>();
  const rows = tag("div", "agent-rows agent-scroll");
  const input = tag("input", "", {
    type: "search",
    maxlength: "200",
  });
  function search(open: boolean) {
    bar.hidden = open;
    field.hidden = !open;
    if (open) input.focus();
    else {
      input.value = "";
      draw();
      find.focus();
    }
  }
  input.oninput = () => {
    folded.clear();
    rows.scrollTop = 0;
    draw();
  };
  input.onkeydown = (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      e.stopPropagation();
      e.preventDefault();
      search(false);
    }
  };
  const find = action("搜会话", () => search(true), "search");
  const close = mini("", "x", () => search(false));
  bindButton(find, () => ui("搜会话", "Search sessions"));
  bindButton(close, () => ui("关闭搜索", "Close search"));
  const field = tag(
    "div",
    "line agent-search",
    { hidden: "" },
    icon("search", 14),
    input,
    close,
  );
  const filter = mini("", "list-filter", () => {});
  const menu = tag("div", "agent-menu agent-scroll");
  const picker = popup(filter, menu);
  const bar = tag("div", "line agent-tools", {}, find, spacer(), picker.wrap);
  const active = tag("div", "agent-filters");
  const list = tag("section", "agent-sidebar", {}, bar, field, active, rows);
  localize(() => {
    list.setAttribute("aria-label", ui("Agent 对话", "Agent sessions"));
    input.placeholder = ui("搜索标题、项目或电脑", "Title, project or computer");
    input.setAttribute("aria-label", ui("搜会话", "Search sessions"));
    filter.setAttribute("aria-label", ui("筛选会话", "Filter sessions"));
  });

  function thread(s: Session) {
    const id = targetOf(s);
    const fresh = unread.has(id);
    const running = s.open && s.busy && !s.asking;
    const state = s.asking ? ui("等你回复", "Needs your reply") : running ? ui("运行中", "Running") : !s.open ? ui("已结束", "Ended") : "";
    const title = s.title || s.summary || agentName(s.agent);
    const label = [title, fresh && ui("未读", "Unread"), agentName(s.agent), machineName(s.machine), state, new Date(s.last_active_at).toLocaleString(locale())]
      .filter(Boolean)
      .join(" · ");
    const b = action(label, () => go("remote/" + encodeURIComponent(id)), "", "agent-thread");
    b.dataset.id = id;
    if (picked === id || picked === s.id) b.setAttribute("aria-current", "page");
    const glyph = icon(agentIcon(s.agent), 15);
    if (s.agent === "claude") glyph.setAttribute("viewBox", "3 3 18 18");
    const mark = tag("span", "agent-mark", { title: agentName(s.agent) }, glyph);
    if (s.asking) mark.dataset.tone = "asking";
    if (fresh) mark.dataset.unread = "true";
    b.replaceChildren(
      mark,
      tag("span", "cut", {}, title),
      running
        ? tag("span", "ds-spinner", { "aria-hidden": "true" })
        : tag("time", "", { datetime: s.last_active_at }, shortAge(s.last_active_at)),
    );
    return b;
  }

  function draw() {
    const machines = machineOptions(sessions ?? []);
    for (const [id, name] of machines) machines.set(id, machineName(name));
    const sources = new Map(sessions?.map((s) => [machineOf(s), sourceOf(s)]));
    const all = projects()?.projects.filter((p) => !p.hidden) ?? [];
    const options = new Map(all.map((p) => [String(p.id), p.name]));
    if (options.size) options.set("other", ui("未关联项目", "No linked project"));
    if (!options.has(project)) project = "";
    if (machines.size < 2 || !machines.has(machine)) machine = "";
    const filters = [
      {
        label: ui("来源电脑", "Computer"),
        value: machine,
        values: machines,
        set: (v: string) => (machine = v),
        show: machines.size > 1,
      },
      { label: ui("项目", "Project"), value: project, values: options, set: (v: string) => (project = v), show: options.size > 0 },
    ].filter((f) => f.show);
    picker.wrap.hidden = !filters.length;
    const names = filters.map((f) => f.label).join(ui("或", " or "));
    filter.title = ui("按" + names + "筛选", "Filter by " + names);
    paint(menu, [[...sources], filters.map((f) => [f.label, f.value, [...f.values]])], () =>
      filters.flatMap((f) => [
        tag("div", "agent-caption", {}, f.label),
        ...[["", ui("不限", "All")], ...f.values].map(([id, name]) => {
          const b = action(name, () => {
            picker.close();
            f.set(id);
            folded.clear();
            rows.scrollTop = 0;
            draw();
            filter.focus();
            if (picked && picked !== "new" && !rows.querySelector("[aria-current]")) go("remote");
          });
          b.setAttribute("aria-pressed", String(f.value === id));
          b.replaceChildren(tag("span", "cut", {}, name), spacer());
          const source = f.values === machines && sources.get(id);
          if (source && source !== "unknown") b.prepend(icon(source === "local" ? "monitor" : "cloud", 14));
          if (f.value === id) b.append(icon("check", 14));
          return b;
        }),
      ]),
    );
    paint(active, [machine, project, machines.get(machine), options.get(project)], () =>
      filters
        .filter((f) => f.value)
        .map((f) => {
          const label = f.label + " · " + f.values.get(f.value);
          const b = action(ui("清除筛选 ", "Clear filter ") + label, () => {
            f.set("");
            draw();
          });
          b.replaceChildren(tag("span", "cut", {}, label), icon("x", 13));
          return b;
        }),
    );
    const groups = groupsFor(sessions ?? [], project, machine, input.value);
    const filtered = !!(machine || project || input.value.trim());
    const current = rows.querySelector<HTMLElement>("[aria-current]")?.dataset.id;
    paint(
      rows,
      [
        groups,
        [...unread.keys()],
        [...options],
        [...machines],
        picked,
        failed,
        !!sessions,
        filtered,
        [...folded],
        Math.floor(Date.now() / 60000),
      ],
      () => [
        failed && note(t("sessionsFailed")),
        !sessions && !failed && note(t("loadingSessions")),
        sessions && !groups.length && note(t(filtered ? "noMatchingSessions" : "noSessions")),
        (sessions || failed) && !groups.length && action(newSessionLabel(), () => {
          const filter = { machineKey: machine, projectId: Number(project) || undefined, unlinked: project === "other" };
          start(project || machine ? filter : undefined);
        }, "plus"),
        ...groups.map((group, index) => {
          const expanded = !folded.has(group.key);
          const name = options.get(String(group.rows[0].project_id)) ?? group.name;
          const source = { local: t("localMachine"), remote: ui("远程", "Remote"), unknown: ui("来源未知", "Unknown source") }[group.source];
          const host = machines.get(group.machine);
          const location = [...new Set([source, host].filter(Boolean))].join(" · ");
          const heading = action(
            name + " · " + location,
            () => {
              if (expanded) folded.add(group.key);
              else folded.delete(group.key);
              draw();
              rows.querySelectorAll<HTMLButtonElement>(".agent-folder")[index]?.focus({ preventScroll: true });
            },
            "",
            "agent-folder",
          );
          heading.setAttribute("aria-expanded", String(expanded));
          heading.replaceChildren(icon("chevron-right", 14), icon("folder", 15), tag("span", "cut", {}, name));
          if (!expanded && group.rows.some(row => unread.has(targetOf(row)))) {
            heading.append(tag("span", "lab-dot", { title: ui("有未读会话", "Unread sessions") }));
          }
          if (group.source !== "unknown") {
            const device = tag(
              "span",
              "agent-device",
              { title: location },
              icon(group.source === "local" ? "monitor" : "cloud", 14),
            );
            heading.append(device);
          }
          const first = group.rows[0];
          const add = mini(newSessionLabel() + " · " + name + " · " + location, "plus", () => {
            const place = projects()?.projects.find(row => row.id === first.project_id)?.place;
            start({ machineKey: group.machine, projectId: first.project_id, project: first.project, preferred: place ?? undefined });
          });
          return tag("div", "agent-group", {}, tag("div", "line agent-group-head", {}, heading, add),
            ...(expanded ? group.rows.map(thread) : []));
        }),
      ],
    );
    const selected = rows.querySelector<HTMLElement>("[aria-current]");
    if (selected && selected.dataset.id !== current) selected.scrollIntoView({ block: "nearest" });
  }

  return {
    list,
    show(id: string, data: Session[] | undefined, lost: boolean, filterId?: number) {
      if (filterId) {
        project = String(filterId);
        input.value = machine = "";
        bar.hidden = false;
        field.hidden = true;
        for (const s of data ?? []) if (s.project_id === filterId) folded.delete(groupKey(s));
        rows.scrollTop = 0;
      }
      // 新建后第一次渲染时旧名单里还没有它，等新名单到了再展开所在组。
      if (id && (id !== picked || !sessions?.some((s) => targetOf(s) === id || s.id === id))) {
        const target = data?.find((s) => targetOf(s) === id || s.id === id);
        if (target) {
          folded.delete(groupKey(target));
          if (!groupsFor([target], project, machine, input.value).length) {
            project = machine = input.value = "";
            bar.hidden = false;
            field.hidden = true;
          }
        }
      }
      picked = id;
      sessions = data;
      failed = lost;
      draw();
    },
  };
}
