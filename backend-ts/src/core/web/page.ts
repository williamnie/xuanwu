/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh, localize, locale, preference, currentLanguage, setLanguage } from "./i18n.ts";
import type { Board } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { boardPanel } from "./board.ts";
import { keepLinked, type Wire } from "./link.ts";
import { button, clockText, dayText, editor, icon, type Kid, note, paint, prose, requestCard as card, row, section, spokenCard, tag } from "./dom.ts";
import { answerSubject } from "./answerSubject.ts";
import { dockMode } from "./workspace.ts";
import { composerDock } from "./float.ts";
import { sessionsPanel } from "./sessions.ts";
import { homePanel } from "./home.ts";
import { reviewResultPanel } from "./reviewPanel.ts";
import { watchResultPanel } from "./sessionWatch.ts";
import { followupPanel } from "./followup.ts";
import { takeoverResultPanel } from "./takeover.ts";
import { snoozeButton } from "./snooze.ts";
import { canReportCard, cardsOn, itemOf, jobTitle, pageOf, waitingCount } from "./homeRows.ts";
import { chatAlerts } from "./chatAlerts.ts";
import { chatIndicator } from "./chatUnread.ts";
import { sidebar } from "./nav.ts";
import { type CreateIssue, newIssue } from "./newIssue.ts";
import { needsAttention, settingsPanel, settingsRoute } from "./settings.ts";
import { onReload, restore } from "./drafts.ts";
import { mentionMenu } from "./mention.ts";
import { dailyPanel } from "./daily.ts";
import { oldProjectRoute } from "./projectScope.ts";
import type { State } from "./state.ts";
import { conversation } from "./conversation.ts";
import { contextStatusText } from "./contextStatus.ts";
import { webChatSummary } from "./chatSummary.ts";
import { unknownActionsLoader } from "./unknownActions.ts";
import { uploads } from "./uploads.ts";
import { sendKey } from "./sendKey.ts";

/** 页面不记事：来一份快照就照着摆一遍，按钮都是发一个请求。 */
let state: State | undefined;
let linked = false;
let sending = false;
const sayKey = sendKey();
const retryHeldKey = sendKey();
const discardHeldKey = sendKey();
let draft = onReload();
let editingCare = false;
const reported = new Set<string>();
let unseen = new Set<string>();
const unknowns = unknownActionsLoader(() => render());

const post = async (path: string, body: unknown): Promise<boolean> => !!await ask(path, body);
async function ask(path: string, body: unknown, report = say): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetch(`/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({})) as { error?: string; command?: string };
    if (response.status === 401) void link();
    if (response.status === 428) {
      const given = await codeFrom(answer.command ?? "", answer.error ?? "");
      return given ? await ask(path, { ...body as object, code: given }, report) : undefined;
    }
    report(response.ok ? "" : answer.error ?? t("failed"));
    return response.ok ? answer : undefined;
  } catch { report(t("unreachable")); return undefined; }
}
const say = (text: string) => { problem.textContent = text; problem.hidden = !text; };

// —— 固定的骨架，输入框都在这里，重画时不会动到它们 ——
const about = note("");
const date = tag("span", "lab-date-label");
const time = tag("span");
const clock = tag("time", "lab-clock", {}, date, time);
const status = tag("span", "ds-status-pill");
const speed = tag("div", "lab-speed");
const trial = tag("button", "ds-btn ds-btn--sm lab-trial", { type: "button", "aria-expanded": "false", "aria-controls": "lab-speed" });
const tools = tag("div", "lab-tools", { id: "lab-speed" }, about, speed);
trial.onclick = () => trial.setAttribute("aria-expanded", String(trial.getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", event => {
  if (event.target !== trial && !tools.contains(event.target as Node)) trial.setAttribute("aria-expanded", "false");
});
trial.hidden = tools.hidden = clock.hidden = true;
async function sayHeldCommand(key: ReturnType<typeof sendKey>, commandKey: "retryHeldCommand" | "discardHeldCommand") {
  const text = t(commandKey);
  if (await post("say", { text, files: [], key: key.of(text) })) { key.sent(); chat.bottom(); }
}
const chat = conversation(say, () => sayHeldCommand(retryHeldKey, "retryHeldCommand"), () => sayHeldCommand(discardHeldKey, "discardHeldCommand"));
const desk = tag("section", "lab-desk");
const problem = tag("p", "lab-problem", { role: "alert" });
problem.hidden = true;
const input = tag("textarea", "", { "data-draft": "chat", rows: "1", role: "combobox", "aria-autocomplete": "list", "aria-controls": "lab-mention", "aria-expanded": "false" });
const send = tag("button", "ds-send", { type: "submit" }, icon("arrow-up", 16));
function updateSend() {
  send.disabled = sending || (!input.value.trim() && !files.drafts.length);
}
const files = uploads({ report: say, changed: updateSend });
input.addEventListener("input", updateSend);
const attach = tag("button", "ds-icon-btn", { type: "button" }, icon("paperclip", 14));
/** 打 @ 弹出来的：点名派给哪个代码 AI、说的是哪个项目。 */
const menu = mentionMenu(input);
const mention = tag("button", "ds-icon-btn", { type: "button" }, icon("at-sign", 16));
const context = tag("button", "lab-home-link", { type: "button" });
function insert(text: string) {
  input.setRangeText(text, input.selectionEnd, input.selectionEnd, "end");
  input.focus();
  input.dispatchEvent(new Event("input"));
}
mention.onclick = () => insert(/[a-zA-Z0-9._%+-]$/.test(input.value.slice(0, input.selectionStart)) ? " @" : "@");
context.onclick = () => insert(` Issue #${Number(itemOf(where))} `);
const composer = tag("form", "ds-composer lab-composer", {}, menu.root, files.picks, input, tag("div", "ds-composer-foot", {}, attach, files.picker, mention, context, tag("span", "spacer"), send));
const tabs = tag("nav", "ds-tabs");
const side = tag("div", "lab-side-body");
const settings = settingsPanel({ ask, post, go, render, syncLanguage, projectDetail: id => fetchItem("projects", id), begin() {
  // 第一句话只是备好，发不发由主人定。
  if (!input.value && !state?.talkCount) input.value = t("helloDraft");
  go("chat");
  input.focus();
} });
/** 每一页、设置分类和来信都能从网址直接打开。空的是首页。 */
let where = location.hash.slice(1);
let page = "";
let conversationPage = "chat", following = false, searching = false;
const chatTitle = tag("h1");
const find = tag("button", "ds-icon-btn", { type: "button" });
const follow = tag("button", "lab-home-link", { type: "button", "aria-controls": "lab-follow" });
const closeFollow = tag("button", "ds-icon-btn lab-hide-follow", { type: "button" }, icon("x", 16));
const chatBar = tag("header", "lab-chat-head", {}, chatTitle, find, follow);
function searchTalk(query: string) {
  searching = true;
  if (matchMedia("(max-width: 980px)").matches) following = false;
  if (page !== "chat" || where === "letters") go("chat"); else layout();
  chat.find(query);
}
find.onclick = () => { if (searching) { searching = false; layout(); } else searchTalk(""); };
function toggleFollow() {
  following = !following;
  if (following && matchMedia("(max-width: 980px)").matches) searching = false;
  layout();
  if (!following) follow.focus();
}
follow.onclick = closeFollow.onclick = toggleFollow;
const fetchItem = (id: string, item: string | number) => fetch(`/api/page?id=${id}&item=${encodeURIComponent(item)}`, { signal: AbortSignal.timeout(10_000) }).then(answer => answer.ok ? answer.json() : undefined, () => undefined);
const projectsView = () => state?.pages.find(page => page.id === "projects")?.view as ProjectsView | undefined;
const createIssue: CreateIssue = async (draft, report) => {
  const result = await ask("page", { id: "issues", act: "create", ...draft }, report);
  if (!result) return;
  say(typeof result.warning === "string" ? result.warning : "");
  return Number(result.created);
};
const board = boardPanel({
  chat: () => { searching = following = false; go("chat"); }, projects: projectsView, instance: () => state?.instanceId,
  create: createIssue,
  retry: agent => post("page", { id: "issues", act: "retry", agent }),
  move: (issues, to, from) => post("page", { id: "issues", act: "move", issues, to, from }),
  reorder: (issue, target, side) => post("page", { id: "issues", act: "reorder", issue, target, side }),
  archive: params => fetchItem("issues", "archive?" + params),
  detail: item => fetchItem("issues", item),
  steps: (issue, job) => fetch(`/api/page?id=issues&item=${encodeURIComponent(`run?issue=${issue}&job=${job}`)}`, { signal: AbortSignal.timeout(12_000) })
    .then(async answer => answer.ok ? await answer.json() : { problem: String((await answer.json()).error ?? "") }).catch(() => ({ problem: "" })),
  picked: () => layout(),
  go: item => go(item ? `issues/${item}` : "issues"),
});
const sessions = sessionsPanel({ list: () => fetchItem("remote", ""), one: id => fetchItem("remote", id), projects: projectsView, go });
/** 插件的页，按编号。 */
const panels: Record<string, { root: HTMLElement; side: HTMLElement; open(): boolean; show(view: unknown, item: string, filter?: number): void }> = {
  remote: sessions, review: reviewResultPanel(() => state?.subjectsVersion, go),
  watch: watchResultPanel(() => state?.subjectsVersion, () => state?.timeZone, go, ref => post("stop", { ref })),
  followup: followupPanel(() => state?.subjectsVersion, () => state?.timeZone, go, ref => post("stop", { ref })),
  takeover: takeoverResultPanel(() => state?.subjectsVersion, go, ref => post("stop", { ref })),
  diary: dailyPanel(day => fetchItem("diary", day)),
  issues: { ...board, show: (view, item, filter) => board.show(view as Board, item, filter) },
};
const dock = composerDock({ composer, input, drafted: () => !!input.value.trim() || !!files.drafts.length, desk, problem, chat: () => go(conversationPage) });
const openIssue = (id: number) => go(`issues/${id}`);
const answerInComposer = (ref: string) => { if (!input.value.trim()) input.value = t("answerTo", ref); updateSend(); dock.expand(true); };
const chatSummary = webChatSummary({
  go, answer: answerInComposer, stop: ref => post("stop", { ref }), post, chatRoot: chat.root, onUnknownChanged: () => unknowns.sync(state, true),
});
const home = homePanel({
  go, issue: openIssue, stop: ref => post("stop", { ref }), cancel: ref => post("cancel", { ref }),
  onUnknownChanged: () => unknowns.sync(state, true),
  create: () => newIssue("", projectsView(), createIssue, openIssue),
  answer: answerInComposer,
});
function go(to: string): void {
  if (to.startsWith("focus/")) {
    const ref = itemOf(to);
    go("");
    requestAnimationFrame(() => {
      const target = Array.from(home.root.querySelectorAll<HTMLElement>("[data-ref]")).find(el => el.dataset.ref === ref);
      if (!target) return;
      const group = target.closest("details");
      if (group) group.open = true;
      target.scrollIntoView({ block: "center" });
    });
    return;
  }
  // 每到一处留一步，浏览器的后退就能用。
  const returning = chat.root.hidden, changed = to !== where;
  if (changed) chatSummary.close();
  where = to;
  history[changed ? "pushState" : "replaceState"](null, "", location.pathname + location.search + (to ? `#${to}` : ""));
  render();
  if (returning && !chat.root.hidden) chat.bottom();
}
window.addEventListener("hashchange", () => { where = location.hash.slice(1); render(); });
/** 右边那一栏只有对话页和点开了详情的插件页才有。 */
function layout(): void {
  const panel = panels[page];
  chat.root.hidden = chatBar.hidden = tabs.hidden = side.hidden = closeFollow.hidden = page !== "chat";
  chat.search.hidden = page !== "chat" || !searching;
  const show = page === "chat" && following;
  if (page === "chat") {
    follow.setAttribute("aria-expanded", String(show));
    follow.replaceChildren(icon("panel-right", 16), t(show ? "workHide" : "workFollow"));
    find.replaceChildren(icon(searching ? "x" : "search", 16));
    find.title = find.ariaLabel = t(searching ? "close" : "searchChat");
  }
  app.dataset.view = dockMode(page, itemOf(where));
  home.root.hidden = page !== "home";
  aside.hidden = !show && !panel?.open();
  for (const one of Object.values(panels)) one.side.hidden = one !== panel;
  // 看板详情浮在右侧，开关抽屉时都给看板留全宽。
  app.dataset.wide = String(aside.hidden || page === "issues");
}

const theme = tag("button", "ds-icon-btn", { type: "button" });
function paintTheme(value: string): void {
  document.documentElement.dataset.theme = value;
  theme.replaceChildren(icon(value === "dark" ? "sun" : "moon", 15));
}
paintTheme(localStorage.getItem("lab-theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
theme.onclick = () => { const value = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; localStorage.setItem("lab-theme", value); paintTheme(value); };

const app = document.getElementById("app")!;
const aside = tag("aside", "lab-side", { id: "lab-follow" }, tabs, side, ...Object.values(panels).map(one => one.side), closeFollow);
for (const one of Object.values(panels)) one.root.hidden = true;
const stopAll = button("", () => post("stop", { ref: "all" }), { danger: true, small: true });
const brand = tag("strong");
app.className = "lab";
app.hidden = true;
const unread = chatIndicator(chat.root, () => page === "chat" && conversationPage === "chat" && !state?.onboarding, render,
  chatAlerts(() => { go("chat"); chat.bottom(); }));
const nav = sidebar({ searchTalk, go: id => {
  if (id === "chat") { go("chat"); chat.bottom(); }
  else go(id === "home" ? "" : id);
}, brand, status, stopAll, theme, trial: [clock, trial, tools] });
app.append(nav.root, tag("main", "lab-main bg-grid-tech", {}, chatBar, chat.search, chat.root, home.root, settings.root, ...Object.values(panels).map(one => one.root), dock.bottom, dock.root), aside);
layout();

localize(() => {
  document.documentElement.lang = locale();
  document.title = brand.textContent = t("brand");
  about.textContent = t("simulated");
  trial.textContent = t("trial");
  desk.ariaLabel = t("pending");
  input.ariaLabel = t("prompt");
  mention.title = mention.ariaLabel = t("mention");
  context.textContent = t("workContext");
  chatTitle.textContent = t("chat");
  closeFollow.title = closeFollow.ariaLabel = t("workHide");
  send.ariaLabel = t("send");
  attach.title = t("attachHint");
  attach.ariaLabel = t("attach");
  files.localize();
  input.title = t("composerHint");
  tabs.ariaLabel = t("sidebar");
  nav.root.ariaLabel = t("navigation");
  theme.ariaLabel = t("theme");
  stopAll.title = t("stopAllHint");
  stopAll.replaceChildren(icon("circle-stop", 13), tag("span", "", {}, t("stopAll")));
});
let savingLanguage = Promise.resolve();
let pending = 0;
function syncLanguage() {
  const choice = { language: currentLanguage(), followBrowser: preference === "auto" };
  pending++;
  savingLanguage = savingLanguage.then(async () => {
    try { await post("language", choice); } finally { pending--; }
  });
}
window.addEventListener("languagechange", () => {
  if (preference === "auto") { setLanguage("auto"); syncLanguage(); render(); }
});

composer.onsubmit = async event => {
  event.preventDefault();
  const text = input.value.trim();
  const mine = files.drafts;
  if ((!text && !mine.length) || sending) return;
  if (mine.some(draft => !draft.id)) return say(mine.some(draft => draft.problem) ? t("removeFailed") : t("waitUploads"));
  const fromHome = page === "home";
  sending = true;
  updateSend();
  const spoken = { text, files: mine.map(draft => draft.id) };
  const ok = await post("say", { ...spoken, key: sayKey.of(JSON.stringify(spoken)) });
  sending = false;
  updateSend();
  if (!ok) return;
  sayKey.sent();
  if (input.value.trim() === text) input.value = "";
  files.drop(...mine);
  updateSend();
  if (fromHome && page === "home") go("chat");
  chat.bottom();
};
attach.onclick = () => files.picker.click();
input.onpaste = files.paste;
document.ondragover = event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); };
document.ondrop = event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  if (state?.onboarding || document.querySelector("dialog[open]")) return;
  files.add(event.dataTransfer.files);
  dock.expand(true);
};
input.onkeydown = event => { if (menu.key(event)) return; if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); composer.requestSubmit(); } };

function paintStatus(s: State): void {
  const ctxLine = contextStatusText(s, now());
  const tone = !linked || s.problem ? "error" : s.thinking || ctxLine || s.forwarding ? "running" : "idle";
  const word = !linked ? t("disconnected") : s.problem ? t("modelError")
    : s.contextStatus?.state === "rebuilding" ? ctxLine
    : s.thinking ? (s.thinking.from === "owner" && ctxLine ? ctxLine : t("thinking", s.thinking.from === "owner" ? "" : t("colonValue", s.thinking.name)))
    : ctxLine || (s.forwarding ? t("advancing") : t("idle"));
  paint(status, [tone, word], () => { status.dataset.tone = tone; return [tag("span", "", { title: word }, word)]; });
}

function render(): void {
  const s = state;
  if (!s) return;
  paintStatus(s);
  app.hidden = false;
  clock.hidden = trial.hidden = tools.hidden = s.real || !!s.onboarding;
  nav.quiet(!!s.onboarding);
  if (s.onboarding) {
    page = "settings";
    dock.hide();
    settings.show(s, undefined, draft?.edit);
    for (const panel of Object.values(panels)) panel.root.hidden = true;
    layout();
    if (draft) { restore(draft); draft = undefined; }
    return;
  }
  paint(speed, s.forwarding, () => ([[t("tenMinutes"), { minutes: 10 }], [t("hour"), { minutes: 60 }], [t("day"), { minutes: 1440 }], [t("nextEvent"), { to: "next" }]] as const)
    .map(([text, body]) => button(text, () => post("forward", body), { icon: "fast-forward", small: true, off: s.forwarding, title: body && "to" in body ? t("nextEventHint") : t("forwardHint", text) })));
  const places: Record<string, [string, string]> = { issues: ["columns-3", t("board")], remote: ["square-terminal", t("sessions")], diary: ["notebook-text", t("diary")] };
  const pages = s.pages.filter(one => panels[one.id]);
  const old = oldProjectRoute(where);
  if (old) {
    where = old.path;
    history.replaceState(null, "", location.pathname + location.search + "#" + where);
  }
  page = pageOf(where, { ...s, pages });
  if (page === "chat") {
    const next = where === "letters" && s.letters ? "letters" : "chat";
    if (next === "letters" && (conversationPage !== next || chat.root.hidden)) following = true;
    conversationPage = next;
  }
  nav.show(page, [
    { id: "home", text: t("home"), icon: "inbox", count: waitingCount(s) }, { id: "chat", text: t("chat"), icon: "message-circle", count: unread(s) },
    ...Object.entries(places).filter(([id]) => pages.some(one => one.id === id)).map(([id, [icon, text]]) => ({ id, icon, text, ...(id === "remote" ? { count: (pages.find(one => one.id === id)!.view as { asking: number }).asking } : {}) })),
  ], { id: "settings", text: t("settings"), icon: "settings", attention: needsAttention(s) }, pages.find(one => one.id === "issues")?.view as Board | undefined, projectsView());
  const mode = dockMode(page, itemOf(where));
  context.hidden = mode !== "issue";
  input.placeholder = t(mode === "home" ? "workPrompt" : "prompt");
  dock.move(mode, home.slot);
  if (page === "chat") {
    if (chatSummary.root.parentNode !== dock.bottom) dock.bottom.insertBefore(chatSummary.root, problem);
  } else {
    chatSummary.close();
    chatSummary.root.hidden = true;
  }
  unknowns.sync(s);
  const category = settingsRoute(where, s);
  settings.show(s, category, draft?.edit, where);
  for (const [id, one] of Object.entries(panels)) {
    one.root.hidden = page !== id;
    if (page === id) one.show(pages.find(row => row.id === id)?.view, itemOf(where), old?.filter);
  }
  const heard = s.talk.findLast(line => line.how !== "owner"), said = heard?.text.replace(/\s+/g, " ").slice(0, 300) ?? "";
  if (page === "home") home.show(s, now(), unknowns.rows);
  layout();
  chat.show(s);
  const rawCards = cardsOn(page, s);
  // 对话页底部只保留倒计时和按住的紧急卡，普通待定/未知回执/后台收进一行可折叠摘要。
  const cards = page === "chat"
    ? { asks: [], grants: [], waiting: rawCards.waiting.filter(item => item.kind === "countdown" || item.kind === "held"), spoken: [] }
    : page === "home"
      ? { asks: rawCards.asks, grants: rawCards.grants, waiting: rawCards.waiting.filter(item => item.kind === "card" || item.kind === "countdown" || item.kind === "held"), spoken: [] }
      : rawCards;
  if (page === "chat") chatSummary.show(s, now(), unknowns.rows);
  if (paint(desk, [cards, cards.spoken && s.subjectQuestions, s.approvers, s.spokeIn], () => deskCards({ ...s, ...cards }, cards.spoken))) chat.resized();
  if (page === "chat") {
    const letters = conversationPage === "letters" && s.letters;
    paint(tabs, [conversationPage, !!s.letters], () => {
      const tab = (id: string, text: string) => {
        const one = tag("button", "", { type: "button", ...(conversationPage === id ? { "aria-current": "page" } : {}) }, text);
        one.onclick = () => { if (id !== conversationPage) go(id); };
        return one;
      };
      return [tab("chat", t("active")), s.letters && tab("letters", t("inbox"))];
    });
    if (letters) {
      if (draft?.edit === "care") editingCare = true;
      paint(side, ["letters", editingCare || letters], () => lettersTab(letters));
    } else {
      editingCare = false;
      paint(side, ["todo", s.todos, s.jobs, s.jobs.map(job => jobTitle(s, job)), s.alarms], () => todoTab(s));
    }
  }
  if (draft) { restore(draft); draft = undefined; }
  updateSend();
  dock.say(heard?.how === "system" ? said : said && t("lastReply", said), s.thinking?.from === "owner");
  const showable = s.waiting.filter(item => item.kind === "countdown" || item.kind === "card" || item.kind === "later");
  unseen = new Set([...showable, ...s.grants.filter(item => item.state === "card")].filter(item => !item.seen).map(item => item.ref));
  for (const ref of reported) if (!unseen.has(ref)) reported.delete(ref);
  tickClock();
}

const now = () => Date.now() + (state?.skew ?? 0);
function tickClock(): void {
  if (!state) return;
  if (!state.real) {
    const at = now();
    date.textContent = dayText(at);
    time.textContent = clockText(at, true);
  }
  for (const at of desk.querySelectorAll<HTMLElement>("[data-due]")) {
    const left = Math.max(0, Math.ceil((Number(at.dataset.due) - now()) / 1000));
    at.textContent = left ? t("startsIn", left) : t("imminent");
  }
  if (state.contextStatus && (state.contextStatus.state !== "idle" || (state.contextStatus.work && state.contextStatus.work !== "idle"))) {
    paintStatus(state);
    chat.tick();
  }
  // 滚进画面、关掉弹窗后不一定有新快照，随已有的倒计时更新再看一次。
  if (unseen.size > reported.size) reportSeen();
}

/** 真画到屏幕上、页面也开在眼前，才告诉玄武“看见了”，倒计时从这时起数。 */
let framePending = false;
function reportSeen(): void {
  if (framePending || !linked || document.visibilityState !== "visible") return;
  framePending = true;
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    framePending = false;
    if (!linked || state?.onboarding) return;
    const refs: string[] = [];
    const hosts = chatSummary.isOpen ? [desk, chatSummary.drawer] : [desk];
    for (const host of hosts) {
      for (const card of host.querySelectorAll<HTMLElement>("[data-ref]")) {
        const ref = card.dataset.ref;
        if (!ref || !unseen.has(ref) || reported.has(ref) || !canReportCard(card)) continue;
        refs.push(ref);
        reported.add(ref);
        if (refs.length === 100) break;
      }
      if (refs.length === 100) break;
    }
    if (refs.length && !await post("shown", { refs })) for (const ref of refs) reported.delete(ref);
  }));
}

const detail = (text: string) => text ? tag("div", "detail", {}, text) : null;

/** 真用时网页上点不了同意：玄武能用主人的 Chrome，网页上的按钮它也按得到。 */
const agree = (s: State, ref: string) => s.approvers ? null : button(t("approve"), () => post("card", { ref, ok: true }), { icon: "check", small: true });
const elsewhere = (s: State) => s.approvers && detail(s.approvers.length ? t("approveOn", s.approvers.join(t("listSeparator"))) : t("pairFirst"));

function deskCards(s: State, spoken: State["todos"] = []): Kid[] {
  const cards = s.waiting.map(item => {
    const stop = (text = t("cancel")) => button(text, () => post("cancel", { ref: item.ref }), { icon: "x", danger: true, small: true });
    const why = [detail(item.cause), detail(item.note)];
    if (item.kind === "countdown") {
      const left = tag("strong", "lab-left", item.dueAt === null ? {} : { "data-due": String(item.dueAt) }, s.spokeIn && s.spokeIn !== zh.web ? t("countdownOn", s.spokeIn) : t("readyToStart"));
      return card(item.ref, "warn", t("countdown"), item.text, [left, ...why], [stop()]);
    }
    if (item.kind === "card") {
      const details = [...why, elsewhere(s), s.subjectsVersion ? snoozeButton(item.ref) : null];
      const actions = [agree(s, item.ref), button(t("decline"), () => post("card", { ref: item.ref, ok: false }), { icon: "x", small: true })];
      return item.said ? spokenCard(item.ref, item.said, item.text, details, actions) : card(item.ref, "warn", t("approval"), item.text, details, actions);
    }
    if (item.kind === "held") return card(item.ref, "idle", t("held"), item.text, [detail(t("heldReason")), ...why], [stop()]);
    if (item.kind === "later") return card(item.ref, "idle", t("scheduled"), item.text, [detail(item.when || (item.dueAt ? t("autoAt", dayText(item.dueAt), clockText(item.dueAt)) : "")), ...why], [stop()]);
    if (item.kind === "started") return card(item.ref, "warn", t("working"), item.text, why, []);
    return card(item.ref, "error", t("unknownResult"), item.text, [detail(t("noReceipt")), ...why], []);
  });
  const questions = spoken.flatMap(todo => {
    const question = s.subjectQuestions?.find(one => one.subjectKey === `todo:${todo.ref.slice(1)}:question`);
    return question ? [spokenCard(todo.ref, todo.next, "", [answerSubject(question, () => post("stop", { ref: todo.ref }))], [])] : [];
  });
  return [...questions, ...s.asks.map(row => card(row.ref, "warn", t("webChange"), row.text, [elsewhere(s)], [button(t("dismiss"), () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })])), ...cards, ...s.grants.map(row => card(row.ref, "warn", t("grantRequest"), row.text, [elsewhere(s)], [
    agree(s, row.ref), button(t("reject"), () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })]))];
}

const stopOf = (ref: string) => button(t("stop"), () => post("stop", { ref }), { icon: "circle-stop", small: true, title: t("stopHint", ref) });

function todoTab(s: State): Kid[] {
  const open = s.todos.filter(todo => todo.state === "open" && todo.who !== "owner");
  const closed = s.todos.filter(todo => todo.state !== "open");
  if (!open.length && !s.jobs.length && !s.alarms.length && !closed.length) {
    return [tag("div", "lab-section", {}, note(t("noActive")))];
  }
  return [
    open.length > 0 && section(t("activeCount", open.length), open.map(todo => row(`${todo.ref} ${todo.title}`, [
      note(`${todo.by === zh.owner ? t("requestedByYou") : t("proposedBy", todo.by)}${todo.nextAt ? t("revisit", dayText(todo.nextAt), clockText(todo.nextAt)) : ""}`), todo.next ? note(t("nextStep", todo.next)) : null, todo.known ? note(t("known", todo.known)) : null,
    ], [stopOf(todo.ref)])), ""),
    s.jobs.length > 0 && section(t("jobs"), s.jobs.map(job => row(`${job.ref} ${jobTitle(s, job)}`, [note(t("jobStarted", dayText(job.startedAt), clockText(job.startedAt), job.progress ? t("commaValue", job.progress) : "", s.real ? "" : t("demoJob")))], [stopOf(job.ref)])), ""),
    s.alarms.length > 0 && section(t("alarms"), s.alarms.map(alarm => row(`${dayText(alarm.at)} ${clockText(alarm.at)}`, [note(`${alarm.text}${alarm.repeat ? t("parenthetical", { daily: t("daily"), weekly: t("weekly"), monthly: t("monthly") }[alarm.repeat] ?? alarm.repeat) : ""}${alarm.paused ? t("pausedSuffix") : ""}`)], [button(t("cancel"), () => post("stop", { ref: alarm.ref }), { icon: "x", small: true })], alarm.paused)), ""),
    closed.length > 0 && section(t("closed"), closed.map(todo => row(`${todo.ref} ${todo.title}`, [note(todo.state === "done" ? t("finished") : t("stopped"))], [], true)), ""),
  ];
}

function lettersTab(letters: NonNullable<State["letters"]>): Kid[] {
  const ROUTE: Record<string, string> = { sorting: t("sorting"), wake: t("woke"), report: t("forReport"), reported: t("reported"), keep: t("filed") };
  const line = (item: typeof letters.list[number]) => row(t("attributed", item.name, item.text), [note(t("letterMeta", dayText(item.at), clockText(item.at), item.from, ROUTE[item.to], item.why ? t("commaValue", item.why) : ""))],
    item.to === "wake" || item.to === "sorting" ? [] : [button(t("wake"), () => post("wake", { id: item.id }), { small: true, title: t("wakeHint") })], item.to === "keep");
  return [
    section(t("notifyWhen"), [editingCare ? editor("care", t("notifyWhen"), letters.care, 8, text => post("care", { text }), () => { editingCare = false; render(); })
      : tag("div", "lab-habits", {}, letters.care ? prose(letters.care) : null, button(letters.care ? t("edit") : t("addOne"), async () => { editingCare = true; render(); }, { small: true }))], ""),
    section(t("incoming"), letters.list.map(line), t("emptyInbox")),
  ];
}

/** 填码的一栏。send 返回要告诉主人的毛病，空着就是成了。 */
function codeForm(title: string, words: string, command: string, go: string, send: (code: string) => Promise<string>, cancel?: () => void): { form: HTMLFormElement; box: HTMLInputElement } {
  const box = tag("input", "ds-input", { maxlength: "20", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", "aria-label": t("oneTimeCode") });
  const wrong = tag("p", "lab-problem", { role: "alert" });
  wrong.hidden = true;
  const form = tag("form", "lab-gate", {}, tag("h1", "", {}, title), note(words),
    tag("code", "lab-code", {}, command), tag("div", "lab-actions", {}, button(t("copy"), () => navigator.clipboard.writeText(command), { small: true })),
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, t("oneTimeCode")), box), wrong,
    tag("div", "lab-actions", {}, tag("button", "ds-btn ds-btn--primary", { type: "submit" }, go), cancel ? button(t("cancel"), async () => cancel(), {}) : null));
  form.onsubmit = async event => { event.preventDefault(); wrong.textContent = await send(box.value); wrong.hidden = !wrong.textContent; };
  return { form, box };
}

/** 还没有能点同意的桌宠或手机：要一个终端里拿的码。取消就返回空。 */
function codeFrom(command: string, why: string): Promise<string | undefined> {
  return new Promise(yes => {
    const end = (code?: string) => { over.remove(); yes(code); };
    const { form, box } = codeForm(t("verify"), t("verifyHint", why), command, t("proceed"), async code => { if (!code.trim()) return t("enterCode"); end(code); return ""; }, () => end());
    const over = tag("div", "lab-gate-page lab-over", { role: "dialog", "aria-modal": "true", "aria-label": t("verify") }, form);
    over.onkeydown = event => { if (event.key === "Escape") end(); };
    document.body.append(over);
    box.focus();
  });
}

/** 还没认过这个浏览器：整页只有填码的一栏。 */
function gate(command: string): void {
  draft = undefined;
  const { form, box } = codeForm(t("newBrowser"), t("browserHint"), command, t("enter"), async code => {
    const answer = await fetch("/api/enter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => undefined);
    if (answer?.ok) { location.reload(); return ""; }
    return (await answer?.json().catch(() => undefined) as { error?: string } | undefined)?.error ?? t("unreachable");
  });
  app.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  app.hidden = false;
  app.className = "lab-gate-page bg-grid-tech";
  app.replaceChildren(form);
  box.focus();
}

const link = keepLinked({
  seen: () => document.visibilityState === "visible",
  ask: async () => { const answer = await fetch("/api/state").catch(() => undefined); return answer?.status === 401 ? (await answer.json() as { command: string }).command : undefined; },
  open: () => { const source = new EventSource("/api/events"); return Object.assign(source, { over: () => source.readyState === EventSource.CLOSED }) as Wire; },
  got: text => {
    const connecting = !linked;
    linked = true;
    state = JSON.parse(text) as State;
    if (!pending) {
      // 老目录第一次连接沿用浏览器原来的选择。以后别的标签页也跟着改。
      const choice = state.followBrowser ? "auto" : state.language;
      if (choice && choice !== preference) setLanguage(choice);
      if (connecting && state.language !== currentLanguage()) syncLanguage();
    }
    render();
  },
  // 玄武重启过的话，摆出来的要重新报一遍。
  lost: () => { linked = false; reported.clear(); render(); },
  stranger: gate,
  later: work => void setTimeout(work, 1500),
});
void link();
document.addEventListener("visibilitychange", () => { render(); void link(); });
setInterval(tickClock, 250);
