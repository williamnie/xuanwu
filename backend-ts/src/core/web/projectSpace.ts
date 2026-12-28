/// <reference lib="dom" />
import type { AppAgentSessionList } from "../../app/appSessionContract.ts";
import type { ArchivePage, Board, BoardIssue } from "../packages/issues/issues.ts";
import type { ProjectsView, ProjectRow, ProjectDetail } from "../packages/projects/projects.ts";
import type { BoardPanel } from "./board.ts";
import { button, clockText, dayText, icon, type Kid, note, paint, tag } from "./dom.ts";
import { locale, machineName, t } from "./i18n.ts";
import { projectEditor, type ProjectTools } from "./projects.ts";
import { projectGroups, projectLinks, projectRoute, projectSessions, projectTabs, type ProjectTab } from "./projectScope.ts";

interface Tools extends ProjectTools {
  go(route: string): void;
  create(name: string): void;
  answer(ref: string): void;
  board: BoardPanel;
  archive(id: number): Promise<ArchivePage | undefined>;
  sessions(): Promise<AppAgentSessionList | undefined>;
}
const labels = { overview: "spaceOverview", board: "board", sessions: "sessions", profile: "spaceProfile", settings: "spaceSettings" } as const;
const when = (at: number) => dayText(at) + " " + clockText(at);
const path = (id: number, tab: ProjectTab = "overview") => "projects/" + id + (tab === "overview" ? "" : "/" + tab);
const section = (title: string, children: Kid[], action?: HTMLElement) => tag("section", "lab-space-block", {},
  tag("header", "", {}, tag("h2", "", {}, title), action), ...children);
const meta = (name: string, text: string) => tag("div", "lab-space-fact", {}, tag("dt", "", {}, name), tag("dd", "", {}, text));

/** 全部项目负责查找和恢复隐藏的项目。单个项目独立占一页，配置不挤在概览旁边。 */
export function projectSpace(tools: Tools) {
  const root = tag("section", "lab-space");
  const header = tag("header", "lab-space-head"), directory = tag("div", "lab-directory");
  const search = tag("input", "ds-input", { type: "search", maxlength: "200" }), filter = tag("div", "lab-directory-tools"), list = tag("div");
  directory.append(filter, list);
  const overview = tag("div", "lab-space-overview"), sessions = tag("div", "lab-space-sessions");
  const editor = projectEditor(tools);
  const warning = tag("div", "lab-space-warning", { role: "status" });
  const pages = { overview, board: tools.board.root, sessions, profile: editor.profile, settings: editor.settings };
  root.append(header, directory, warning, ...Object.values(pages));
  let view: ProjectsView, board: Board | undefined, current: ProjectRow | undefined, remote = false, showHidden = false;
  let tab: ProjectTab = "overview", detail: ProjectDetail | undefined, failed = false, ticket = 0;
  let recent: ArchivePage | undefined, historyKey = "", historyTicket = 0, historyFailed = false;
  let sessionTicket = 0, lastCheck = 0;
  const go = (to: ProjectTab) => { if (current) tools.go(path(current.id, to)); };
  const link = (name: string, to: ProjectTab) => {
    const el = tag("button", "lab-home-link", { type: "button" }, name, icon("arrow-right", 13));
    el.onclick = () => go(to);
    return el;
  };

  function drawDirectory() {
    const hidden = view.projects.filter(p => p.hidden).length;
    search.placeholder = search.ariaLabel = t("spaceFind");
    paint(filter, [hidden, showHidden], () => [search, hidden ? button(showHidden ? t("hideHidden") : t("showHidden", hidden),
      async () => { showHidden = !showHidden; drawDirectory(); }) : null]);
    const q = search.value.trim().toLowerCase();
    const found = view.projects.filter(p => (showHidden || !p.hidden) &&
      [p.name, ...p.aliases, ...p.places.map(place => place.path)].some(word => word.toLowerCase().includes(q)));
    paint(list, [found, board?.issues], () => found.length ? found.map(one => {
      const group = projectGroups(one.id, board?.issues ?? []);
      const open = tag("button", "lab-directory-open", { type: "button" }, icon("folder", 16),
        tag("span", "", {}, tag("strong", "", {}, one.name), note(one.about || one.places.map(p => p.path).join(t("listSeparator")) || t("noFolder"))),
        one.hidden ? note(t("hidden")) : board ? note(t("spaceCount", group.waiting.length, group.running.length)) : null, icon("chevron-right", 14));
      open.onclick = () => tools.go(path(one.id));
      return tag("div", "lab-directory-row", {}, open, one.hidden ? button(t("showAgain"), () => tools.send({ act: "set", project: one.id, set: { hidden: false } })) : null);
    }) : [note(q || hidden ? t("noMatches") : t("noProjects"))]);
  }
  search.oninput = drawDirectory;

  function drawHeader() {
    const one = current;
    paint(header, [one?.id, one?.name, one?.hidden, tab, !!board, remote], () => {
      if (!one) return [tag("h1", "", {}, t("allProjects"))];
      const add = tag("button", "ds-btn ds-btn--primary", { type: "button" }, icon("plus", 14), t("newTask"));
      add.onclick = () => tools.create(one.name);
      const settings = tag("button", "ds-icon-btn", { type: "button", title: t("spaceSettings"), "aria-label": t("spaceSettings"), "aria-pressed": String(tab === "settings") }, icon("settings", 16));
      settings.onclick = () => go(tab === "settings" ? "overview" : "settings");
      const tabs = projectTabs.filter(key => key !== "settings" && (key !== "board" || board) && (key !== "sessions" || remote)).map(key => {
        const btn = tag("button", "", { type: "button", ...(tab === key ? { "aria-current": "page" } : {}) }, t(labels[key]));
        btn.onclick = () => go(key);
        return btn;
      });
      return [tag("div", "lab-space-title", {}, tag("h1", "", {}, one.name), one.hidden && note(t("hidden")), board && add, settings),
        tag("nav", "ds-tabs", { "aria-label": one.name }, ...tabs)];
    });
  }

  function task(one: BoardIssue) {
    const running = one.status === "doing", done = one.status === "done", waiting = one.status === "needs_user";
    const el = tag("button", "lab-space-task", { type: "button", "data-status": one.status },
      icon(done ? "circle-check" : running ? "loader" : waiting ? "inbox" : "clock-3", 16),
      tag("span", "", {}, tag("strong", "", {}, one.title), one.note ? note(one.note) : null,
        tag("small", "", {}, [one.ref, one.status === "queued" ? t("queue") : "", one.agent, when(one.at)].filter(Boolean).join(" · "))),
      icon("chevron-right", 16));
    el.onclick = () => tools.go("issues/" + one.id);
    if (!waiting) return el;
    const answer = button(t("answer"), async () => tools.answer(one.ref), { icon: "message-square" });
    return tag("div", "lab-space-decision", {}, el, answer);
  }

  function drawOverview() {
    const one = current;
    if (!one || tab !== "overview") return;
    const group = projectGroups(one.id, board?.issues ?? []);
    if (recent) group.delivered = projectGroups(one.id, recent.issues).delivered;
    const place = one.place ?? (one.places.length === 1 ? one.places[0] : null);
    const agent = view.agents.find(a => a.id === one.agent)?.name ?? one.agent;
    const links = projectLinks(one.remote, detail?.card.envs?.text);
    paint(overview, [one, group, !!board, agent, links, historyFailed, !!recent, !!board?.more?.done, !!detail], () => {
      const tasks: Kid[] = [];
      if (group.waiting.length) tasks.push(section(t("workCount", group.waiting.length), group.waiting.map(task)));
      if (group.running.length) tasks.push(section(t("spaceProgress"), group.running.map(task)));
      if (group.planned.length) tasks.push(section(t("spacePlanned"), group.planned.map(task)));
      if (group.delivered.length) tasks.push(section(t("delivered"), group.delivered.map(task), link(t("spaceViewBoard"), "board")));
      if (historyFailed) tasks.push(note(t("spaceArchiveFailed")), button(t("retry"), async () => { historyKey = ""; loadHistory(); drawOverview(); }));
      else if (board?.more?.done && !recent && !group.delivered.length) tasks.push(note(t("searching")));
      if (!tasks.length) tasks.push(tag("div", "lab-empty", {}, icon("list-checks", 34), note(t(board ? "spaceEmpty" : "spaceBoardOff")),
        !board ? button(t("plugins"), async () => tools.go("settings/plugins")) : null));
      return [tag("div", "lab-space-tasks", {}, ...tasks), tag("div", "lab-space-info", {},
        section(t("spaceInfo"), [one.about && note(one.about),
          tag("dl", "", {}, meta(t("spaceMachine"), place ? machineName(place.machine) : one.places.length ? t("chooseDefault") : t("noFolder")),
            meta(t("spaceAgent"), [agent || t("spaceDefault"), one.model].filter(Boolean).join(" · ")),
            place && meta(t("spaceFolder"), place.path)), link(t("spaceSettings"), "settings")]),
        (links.length || detail) ? section(t("spaceLinks"), links.length ? links.map(item => tag("a", "lab-home-link", { href: item.href, title: item.href, target: "_blank", rel: "noopener noreferrer" }, item.label, icon("arrow-right", 13)))
          : [link(t("spaceAddLinks"), "profile")]) : null,
        one.hints ? section(t("spaceProfile"), [link(t("suggestions", one.hints), "profile")]) : null)];
    });
  }

  // 全局快照只保留最近 20 个已完成任务，较早交付的项目要按编号补查。
  function loadHistory() {
    const id = current?.id;
    const key = id && board?.more?.done ? JSON.stringify([id, board.issues.filter(row => row.status === "done")]) : "";
    if (key === historyKey) return;
    historyKey = key;
    recent = undefined;
    historyFailed = false;
    const mine = ++historyTicket;
    if (!key || !id) return;
    void tools.archive(id).catch(() => undefined).then(result => {
      if (mine !== historyTicket || id !== current?.id) return;
      recent = result;
      historyFailed = !result;
      drawOverview();
    });
  }

  function loadDetail(one: ProjectRow) {
    const mine = ++ticket;
    failed = false;
    void tools.detail(one.id).catch(() => undefined).then(result => {
      if (mine !== ticket || current?.id !== one.id) return;
      detail = result;
      failed = !result;
      refreshDetail();
    });
  }
  function refreshDetail() {
    const one = current;
    warning.hidden = !failed || !one || tab === "board" || tab === "sessions";
    if (!warning.hidden && one) warning.replaceChildren(note(t("spaceLoadFailed")), button(t("retry"), async () => loadDetail(one)));
    if (!one) return;
    if (tab === "profile" || tab === "settings") editor.show(view, one.id, detail, failed);
    drawOverview();
  }
  async function loadSessions() {
    const id = current?.id, mine = ++sessionTicket;
    lastCheck = Date.now();
    if (!id) return;
    const data = await tools.sessions().catch(() => undefined);
    if (mine !== sessionTicket || current?.id !== id || tab !== "sessions") return;
    const matches = projectSessions(id, data?.sessions ?? []);
    paint(sessions, [id, !!data, matches], () => !data ? [note(t("sessionsFailed")), button(t("retry"), loadSessions)]
      : matches.length ? matches.map(one => {
        const open = tag("button", "lab-space-task", { type: "button" }, icon("square-terminal", 16),
          tag("span", "", {}, tag("strong", "", {}, one.title), one.summary ? note(one.summary) : null,
            tag("small", "", {}, [one.agent, one.machine, one.branch, when(Date.parse(one.last_active_at))].filter(Boolean).join(" · "))),
          note(t(one.asking ? "sessionAsking" : one.busy ? "sessionRunning" : "sessionStopped")), icon("chevron-right", 16));
        open.onclick = () => tools.go("remote/" + encodeURIComponent(one.subject_key ?? one.id));
        return open;
      }) : [tag("div", "lab-empty", {}, icon("square-terminal", 34), note(t("spaceSessionsEmpty")))]);
  }
  setInterval(() => {
    if (!root.hidden && !document.hidden && current && tab === "sessions" && Date.now() - lastCheck >= 10000) void loadSessions();
  }, 1000);

  return { root, side: tag("div"), open: () => false,
    show(next: ProjectsView, item: string, data: Board | undefined, hasSessions: boolean) {
      const requested = projectRoute(item), previous = current, oldTab = tab;
      view = next;
      board = data;
      remote = hasSessions;
      current = next.projects.find(p => p.id === requested?.id);
      tab = requested?.tab ?? "overview";
      if ((!board && tab === "board") || (!remote && tab === "sessions")) tab = "overview";
      const changed = previous?.id !== current?.id;
      if (changed) { ticket++; detail = undefined; failed = false; historyKey = ""; recent = undefined; historyTicket++; }
      drawHeader();
      directory.hidden = !!current;
      for (const [key, pane] of Object.entries(pages)) pane.hidden = !current || key !== tab;
      if (!current) {
        warning.hidden = !item;
        if (item) warning.replaceChildren(note(t("spaceMissing")));
        drawDirectory();
        return;
      }
      if (changed || tab !== oldTab) pages[tab].scrollTop = 0;
      if (changed || previous?.noted !== current.noted || previous?.hints !== current.hints) loadDetail(current);
      if (tab === "overview") loadHistory();
      if (tab === "board" && board) tools.board.show(board, "", current.id);
      if (tab === "sessions" && (changed || oldTab !== tab || !sessions.childElementCount || sessions.lang !== locale())) {
        sessions.lang = locale();
        paint(sessions, ["loading", current.id], () => [note(t("loadingSessions"))]);
        void loadSessions();
      }
      refreshDetail();
    },
  };
}
