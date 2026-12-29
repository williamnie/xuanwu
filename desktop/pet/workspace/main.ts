import "./menu.ts";
import { chatAlerts } from "../../../backend-ts/src/core/web/chatAlerts.ts";
import { badgeText, chatIndicator } from "../../../backend-ts/src/core/web/chatUnread.ts";
import { relatedTasks } from "./relatedTasks.ts";
import { tag, note, paint, icon, type State } from "../../../backend-ts/src/core/web/dom.ts";
import { setLanguage, preference, currentLanguage } from "../../../backend-ts/src/core/web/i18n.ts";
import { boardPanel } from "../../../backend-ts/src/core/web/board.ts";
import { agentPanel } from "./agents.ts";
import { settingsPanel, settingsRoute, needsAttention } from "../../../backend-ts/src/core/web/settings.ts";
import { newIssue, type CreateIssue } from "../../../backend-ts/src/core/web/newIssue.ts";
import { inbox } from "./inbox.ts";
import { dailyPanel } from "../../../backend-ts/src/core/web/daily.ts";
import { reviewResultPanel } from "../../../backend-ts/src/core/web/reviewPanel.ts";
import { watchResultPanel } from "../../../backend-ts/src/core/web/sessionWatch.ts";
import { followupPanel } from "../../../backend-ts/src/core/web/followup.ts";
import { takeoverResultPanel } from "../../../backend-ts/src/core/web/takeover.ts";
import { itemOf, waitingCount } from "../../../backend-ts/src/core/web/homeRows.ts";
import { workspaceMatches } from "../../../backend-ts/src/core/web/workspace.ts";
import { connect, ask, post, item, problem, report } from "./client.ts";
import { activity, action, mini, spacer, logo, projects, issues, directory, row, petPanel, view } from "./views.ts";
import { searchHistory } from "./history.ts";
import { messages, requests, desk } from "./chat.ts";

let state: State,
  route = location.hash.slice(1) || "chat",
  searchHit = 0,
  projectFilter: number | undefined;
const root = document.getElementById("app")!,
  mobile = matchMedia("(max-width:740px)");
const current = () => route.split("/")[0],
  closeMenu = () => root.classList.remove("drawer");
const main = tag("main", "lab-main"),
  nav = tag("aside", "desk-nav"),
  list = tag("div", "desk-list"),
  activityList = tag("div"),
  completed = tag("div", "recent-results");
const allColumns = action("全部状态", () => {
  const on = board.root.classList.toggle("all-columns");
  allColumns.textContent = on ? "常用状态" : "全部状态";
});
const details = tag("aside", "lab-side"),
  backdrop = action("关闭侧栏", closeMenu, "", "backdrop");
backdrop.textContent = "";
const chat = messages(go, search),
  pets = petPanel();
const version = () => state?.subjectsVersion,
  zone = () => state?.timeZone;
const stop = (ref: string) => post("stop", { ref });
const openIssue = (id: number) => go("issues/" + id);
const create: CreateIssue = async (draft, show) => {
  const result = await ask("page", { id: "issues", act: "create", ...draft }, show);
  if (!result) return;
  if (typeof result.warning === "string") report(result.warning);
  return Number(result.created);
};
function newTask(name = "") {
  newIssue(name, projects(state), create, openIssue);
}
const files = directory(go, newTask);
const home = inbox(go, stop, chat.reply);
const settings = settingsPanel({
  ask,
  post,
  go,
  render,
  begin: () => chat.reply(),
  projectDetail: (id) => item("projects", id),
  syncLanguage: () => void post("language", { language: currentLanguage(), followBrowser: preference === "auto" }),
});
const board = boardPanel({
  chat: () => chat.reply(itemOf(route) ? "Issue #" + itemOf(route) : ""),
  projects: () => state && projects(state),
  instance: () => state?.instanceId,
  create,
  retry: (agent) => post("page", { id: "issues", act: "retry", agent }),
  move: (issues, to, from) => post("page", { id: "issues", act: "move", issues, to, from }),
  reorder: (issue, target, side) => post("page", { id: "issues", act: "reorder", issue, target, side }),
  archive: (params) => item("issues", "archive?" + params),
  detail: (id) => item("issues", id),
  steps: async (id, job) =>
    (await item<import("../../../backend-ts/src/core/packages/codeSteps.ts").RunSteps>(
      "issues",
      "run?issue=" + id + "&job=" + job,
    )) ?? { problem: "读取步骤失败" },
  picked: () => {
    details.hidden = !board.open() || current() !== "issues";
  },
  go: (id) => go(id ? "issues/" + id : "issues"),
});
const chooseAgent = tag("select", "ds-input agent-filter", { "aria-label": "筛选 Code Agent" });
chooseAgent.onchange = () => {
  board.close();
  render();
};
board.root
  .querySelector(".lab-board-bar")!
  .insertBefore(chooseAgent, board.root.querySelector(".lab-board-bar > .lab-actions"));
board.root.querySelector(".lab-board-bar")!.insertBefore(allColumns, chooseAgent.nextSibling);
const sessions = agentPanel(go, () => state && projects(state), () => navigation(current()));
const sessionList = sessions.list;
const diary = dailyPanel((day) => item("diary", day));
const results: Record<string, ReturnType<typeof reviewResultPanel>> = {
  review: reviewResultPanel(version, go),
  watch: watchResultPanel(version, zone, go, stop),
  followup: followupPanel(version, zone, go, stop),
  takeover: takeoverResultPanel(version, go, stop),
};
const top = tag("div", "line nav-head"),
  tabs = tag("div", "mode"),
  links = tag("div", "links"),
  foot = tag("div", "line nav-foot");
const chatTab = action("玄武", () => go("chat"));
chatTab.prepend(logo());
const agentTab = action("Agents", () => go("remote"), "square-terminal");
const agentBadge = tag("span", "lab-badge", { "aria-hidden": "true" });
agentTab.append(agentBadge);
tabs.append(chatTab, agentTab);
list.append(activityList, completed, chat.chat.days);
nav.append(top, tabs, links, list, sessionList, foot);
const switcher = mini("打开侧栏", "panel-left", menu);
switcher.classList.add("switcher");
const back = mini("返回", "arrow-left", () => {
  if (current() === "settings" || history.length <= 1) go("chat");
  else history.back();
});
back.classList.add("return-page");
const simulation = note("试用中枢");
simulation.classList.add("trial-tag");
const relatedJobs = tag("div", "related-jobs");
const where = tag("span", "context");
chat.bottom.append(where);
function presence(s: State) {
  const tasks = relatedTasks(s.jobs, issues(s));
  paint(relatedJobs, tasks, () =>
    tasks.map((task) => row(task.title, () => go(task.path), note(task.label), icon(task.icon, 15))),
  );
  where.hidden = !s.thinking;
  where.textContent = s.thinking?.doing || "正在处理";
}
const panels = [
  chat.chat.root,
  home.root,
  files.root,
  board.root,
  sessions.root,
  diary.root,
  settings.root,
  pets.root,
  ...Object.values(results).map((x) => x.root),
];
const offline = tag("section", "directory");
main.append(switcher, back, simulation, problem, ...panels, offline, relatedJobs, desk, chat.bottom);
details.append(board.side);
root.append(nav, backdrop, main, details);
const systemTheme = matchMedia("(prefers-color-scheme:dark)");
function applyTheme(value = localStorage.getItem("workspace-theme") || "auto") {
  document.documentElement.dataset.theme = value === "auto" ? (systemTheme.matches ? "dark" : "light") : value;
}
applyTheme();
systemTheme.onchange = () => {
  applyTheme();
  render();
};
const look = tag("section", "appearance");
settings.root.querySelector(".lab-settings-main")!.prepend(look);
function appearance(on: boolean) {
  look.hidden = !on;
  if (!on) return;
  const active = localStorage.getItem("workspace-theme") || "auto";
  paint(look, active, () => [
    tag("h2", "", {}, "外观"),
    tag(
      "div",
      "looks",
      {},
      ...["浅色", "深色", "跟随系统"].map((title, i) => {
        const value = ["light", "dark", "auto"][i];
        const b = action(title, () => {
          localStorage.setItem("workspace-theme", value);
          applyTheme(value);
          render();
        });
        b.prepend(tag("span", "preview " + value, {}, tag("i")));
        b.setAttribute("aria-pressed", String(active === value));
        return b;
      }),
    ),
    tag(
      "div",
      "line",
      {},
      action("管理桌宠", () => go("pet"), "message-circle-more"),
      action("项目默认设置", () => go("projects"), "folder"),
    ),
  ]);
}
function changeTheme() {
  const d = document.documentElement.dataset;
  d.theme = d.theme === "dark" ? "light" : "dark";
  localStorage.setItem("workspace-theme", d.theme);
  render();
}
function menu() {
  root.classList.toggle(mobile.matches ? "drawer" : "collapsed");
}
function go(next: string, push = true) {
  // 共享结果页用空路径返回「待我处理」，桌面端对应「待办」。
  if (!next) next = "home";
  closeMenu();
  const [name, filter] = next.split("@");
  const item = itemOf(name);
  if (name.startsWith("focus/")) {
    go("home");
    requestAnimationFrame(() => {
      const target = Array.from(home.root.querySelectorAll<HTMLElement>("[data-ref]")).find((x) => x.dataset.ref === item);
      if (target) {
        const group = target.closest("details");
        if (group) group.open = true;
        target.scrollIntoView({ block: "center" });
        target.classList.add("focus-item");
        setTimeout(() => target.classList.remove("focus-item"), 1800);
      }
    });
    return;
  }
  if (filter && /^\d+$/.test(filter)) projectFilter = Number(filter);
  if (name !== route) {
    if (current() === "issues" && !name.startsWith("issues/")) board.close();
    if (push) history.pushState(null, "", "#" + name);
    route = name;

    report("");
    if (name === "pet") void pets.refresh();
  }
  render();
  if (route === "chat" && !searchHit) chat.chat.bottom();
  if (mobile.matches && route === "remote" && view(state, "remote")) root.classList.add("drawer");
}
function search() {
  const query = tag("input", "ds-input", { type: "search", placeholder: "搜索项目、任务、对话或编号" });
  const matches = tag("section", "matches");
  const modal: HTMLDialogElement = tag(
    "dialog",
    "desk-dialog",
    {},
    tag(
      "div",
      "line",
      {},
      icon("search", 16),
      query,
      mini("关闭", "x", () => modal.close()),
    ),
    matches,
  );
  const open = (target: string) => {
    modal.close();
    go(target);
  };
  query.oninput = () => {
    const q = query.value.trim();
    matches.replaceChildren(
      ...workspaceMatches(q, issues(state), projects(state)?.projects ?? []).map((r) =>
        row(r.title, () => open(r.path.replace("settings/projects/", "project/")), note(r.meta)),
      ),
      ...(q ? [] : [row("回到对话", () => open("chat"), icon("message-circle", 14))]),
    );
    if (q)
      searchHistory(modal, matches, q, (hit) => {
        searchHit = hit.id;
        go(hit.day === state.today ? "chat" : "chat/" + hit.day);
        searchHit = 0;
      });
  };
  query.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) matches.querySelector("button")?.click();
  };
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
  query.dispatchEvent(new Event("input"));
  query.focus();
}
const unread = chatIndicator(chat.chat.root, () => route === "chat" && !state?.onboarding && !root.classList.contains("drawer"), () => navigation(current()), chatAlerts(() => go("chat")));
function navigation(page: string) {
  const s = state,
    isAgents = page === "remote";
  const has = (key: string) => s.pages.some((x) => x.id === key);
  list.hidden = isAgents;
  sessionList.hidden = !isAgents || !view(s, "remote");
  chatTab.setAttribute("aria-pressed", String(!isAgents));
  agentTab.setAttribute("aria-pressed", String(isAgents));
  const marks = view<{ sessionMarks?: [string, number][] }>(s, "remote")?.sessionMarks;
  const value = badgeText(sessions.updateUnread(s.instanceId, marks, Date.now() + s.skew));
  agentBadge.hidden = !value;
  agentBadge.textContent = value;
  agentTab.ariaLabel = agentTab.title = value ? "Agents · " + value + (currentLanguage() === "zh" ? " 个未读会话" : " unread sessions") : "Agents";
  paint(top, isAgents, () => [spacer(), mini("收起侧栏", "panel-left", menu), mini("搜索 ⌘K", "search", search)]);
  const incoming = unread(s), waiting = waitingCount(s);
  const entry = (title: string, target: string, glyph: string, extra?: HTMLElement, count = 0) => {
    const b = action(title, target === "chat" ? () => chat.reply() : () => go(target), glyph);
    b.removeAttribute("title");
    if (page === target) b.setAttribute("aria-current", "page");
    const value = badgeText(count);
    if (value) b.ariaLabel = title + " " + value + (target === "chat" ? " 条未读消息" : " 件等你");
    return tag("div", "line", {}, b, extra, value && tag("span", "lab-badge", { "aria-hidden": "true" }, value));
  };
  paint(links, [page, has("diary"), incoming, waiting, s.jobs.length, has("issues")], () => [
    entry("对话", "chat", "message-circle", undefined, incoming),
    entry("待办", "home", "inbox", s.jobs.length ? stopButton() : undefined, waiting),
    has("diary") && entry("日报", "diary", "notebook-text"),
    has("issues") &&
      entry(
        "看板",
        "issues",
        "columns-3",
        mini("新建任务", "plus", () => newTask()),
      ),
  ]);
  if (!isAgents) activity(activityList, completed, s, go, route);
  chat.chat.index(s, page === "chat" ? itemOf(route) : null);
  paint(foot, [document.documentElement.dataset.theme, needsAttention(s)], () => [
    action(needsAttention(s) ? "设置 · 需处理" : "设置", () => go("settings/language"), "settings"),
    spacer(),
    mini("切换深浅色", document.documentElement.dataset.theme === "dark" ? "sun" : "moon", changeTheme),
    action("桌宠", () => go("pet"), "message-circle-more"),
  ]);
  simulation.hidden = s.real || !!s.onboarding;
  back.hidden = page === "chat" || page === "issues" || ["home", "diary"].includes(route) || !!s.onboarding;
  switcher.hidden = !!s.onboarding || page === "settings";
}
function stopButton() {
  return mini("全部停止", "circle-stop", () => {
    const confirmStop: HTMLDialogElement = tag(
      "dialog",
      "desk-dialog",
      {},
      tag("h2", "", {}, "停止所有正在执行的工作？"),
      tag(
        "div",
        "line",
        {},
        action("取消", () => confirmStop.close()),
        action(
          "全部停止",
          () => {
            confirmStop.close();
            void stop("all");
          },
          "circle-stop",
          "solid",
        ),
      ),
    );
    confirmStop.onclose = () => confirmStop.remove();
    document.body.append(confirmStop);
    confirmStop.showModal();
  });
}
function render() {
  if (!state) return;
  const s = state,
    page = s.onboarding ? "settings" : current(),
    id = itemOf(route);
  root.hidden = false;
  root.dataset.page = page;
  root.classList.toggle("guide", !!s.onboarding);
  navigation(page);
  const isChat = page === "chat";
  chat.bottom.hidden = !isChat;

  const mode = settingsRoute(route, s);
  settings.show(s, mode, undefined, route);
  appearance(!s.onboarding && mode === "language");
  const directoryPage = page === "project" || page === "projects";
  const chosen = isChat
    ? chat.chat.root
    : page === "settings"
      ? settings.root
      : page === "home"
        ? home.root
        : page === "pet"
          ? pets.root
          : directoryPage
            ? files.root
            : page === "issues" && view(s, page)
              ? board.root
              : page === "remote" && view(s, page)
                ? sessions.root
                : page === "diary" && view(s, page)
                  ? diary.root
                  : results[page]?.root;
  for (const el of panels) el.hidden = el !== chosen;
  offline.hidden = !!chosen;
  if (!chosen)
    offline.replaceChildren(
      note("中枢没有开启这个功能。"),
      action("打开插件设置", () => go("settings/plugins"), "settings"),
    );
  if (directoryPage) files.show(s, Number(id) || 0);
  if (chosen === board.root) {
    const data = view<import("../../../backend-ts/src/core/packages/issues/issues.ts").Board>(s, "issues")!;
    const agents = new Map((projects(s)?.agents ?? []).map((a) => [a.id, a.name]));
    for (const task of data.issues) if (task.agent && !agents.has(task.agent)) agents.set(task.agent, task.agent);
    const prev = projectFilter || id ? "" : chooseAgent.value;
    paint(chooseAgent, [...agents], () => [new Option("全部 Agent", ""), ...[...agents].map(([k, v]) => new Option(v, k))]);
    chooseAgent.value = agents.has(prev) ? prev : "";
    const agent = chooseAgent.value;
    board.show(agent ? { ...data, issues: data.issues.filter((t) => t.agent === agent) } : data, id, projectFilter);
  }
  if (chosen === sessions.root) sessions.show(id, projectFilter);
  if (chosen === diary.root) diary.show(view(s, page));
  if (page === "home") home.show(s, Date.now() + s.skew, id);
  if (Object.hasOwn(results, page)) results[page].show(undefined, id);
  projectFilter = undefined;
  details.hidden = chosen !== board.root || !board.open();
  relatedJobs.hidden = !isChat;
  if (isChat) {
    chat.chat.show(s, id, searchHit);
    chat.show(s);
    presence(s);
    relatedJobs.hidden = !!id;
  }
  if (page === "home" && desk.parentNode !== home.slot) home.slot.append(desk);
  else if (page !== "home" && desk.parentNode !== main) main.insertBefore(desk, chat.bottom);
  desk.hidden = !!s.onboarding;
  if (!s.onboarding) requests(page, s, go);
}
document.addEventListener("click", (e) => {
  const target = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
  if (target?.hash && target.getAttribute("href")?.startsWith("#")) {
    e.preventDefault();
    go(target.hash.slice(1));
  }
});
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]") || !state || state.onboarding) return;
  if (e.key === "Escape") {
    closeMenu();
    if (board.open()) board.close();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    search();
  }
});
mobile.onchange = () => root.classList.remove("collapsed", "drawer");
window.onhashchange = () => go(location.hash.slice(1) || "chat", false);
window.addEventListener("focus", () => {
  if (route === "pet") void pets.refresh();
});
connect((s) => {
  if (state && state.instanceId !== s.instanceId) {
    location.reload();
    return;
  }
  state = s;
  const language = s.followBrowser ? "auto" : s.language;
  if (language && preference !== language) setLanguage(language);
  render();
});
