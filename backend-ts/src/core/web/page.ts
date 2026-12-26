/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Board } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { boardPanel } from "./board.ts";
import { keepLinked, type Wire } from "./link.ts";
import { button, clockText, code, dayText, editor, icon, type Kid, note, paint, prose, row, section, tag } from "./dom.ts";
import { needsAttention, settingsPanel, settingsRoute } from "./settings.ts";
import { onReload, restore } from "./drafts.ts";
import { mentionMenu } from "./mention.ts";
import { dailyPanel } from "./daily.ts";
import { projectsPanel } from "./projects.ts";
import type { State } from "./state.ts";
import { conversation } from "./conversation.ts";
import { uploads } from "./uploads.ts";

/** 页面不记事：来一份快照就照着摆一遍，按钮都是发一个请求。 */
let state: State | undefined;
let linked = false;
let sending = false;
let draft = onReload();
let editingCare = false;
const reported = new Set<string>();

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
    report(response.ok ? "" : answer.error ?? "没办成");
    return response.ok ? answer : undefined;
  } catch { report("连不上玄武，看看它还在不在跑"); return undefined; }
}
const say = (text: string) => { problem.textContent = text; problem.hidden = !text; };

// —— 固定的骨架，输入框都在这里，重画时不会动到它们 ——
const about = note("对外动作全是假的");
const date = tag("span", "lab-date-label");
const time = tag("span");
const clock = tag("time", "lab-clock", {}, date, time);
const status = tag("span", "ds-status-pill");
const speed = tag("div", "lab-speed");
const trial = tag("button", "ds-btn ds-btn--sm lab-trial", { type: "button", "aria-expanded": "false", "aria-controls": "lab-speed" }, "试用");
const tools = tag("div", "lab-tools", { id: "lab-speed" }, about, speed);
trial.onclick = () => trial.setAttribute("aria-expanded", String(trial.getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", event => {
  if (event.target !== trial && !tools.contains(event.target as Node)) trial.setAttribute("aria-expanded", "false");
});
trial.hidden = tools.hidden = clock.hidden = true;
const chat = conversation(say);
const desk = tag("section", "lab-desk", { "aria-label": "等着你的" });
const problem = tag("p", "lab-problem", { role: "alert" });
problem.hidden = true;
const input = tag("textarea", "", { "data-draft": "对话", placeholder: "跟玄武说点什么", "aria-label": "跟玄武说点什么", rows: "2", role: "combobox", "aria-autocomplete": "list", "aria-controls": "lab-mention", "aria-expanded": "false" });
const send = tag("button", "ds-send", { type: "submit", "aria-label": "发送" }, icon("send", 14));
const files = uploads({ report: say });
const attach = tag("button", "ds-icon-btn", { type: "button", title: "加图片或文件，也可以直接粘贴、拖进来", "aria-label": "加图片或文件" }, icon("paperclip", 14));
/** 打 @ 弹出来的：点名派给哪个代码 AI、说的是哪个项目。 */
const menu = mentionMenu(input);
const composer = tag("form", "ds-composer lab-composer", {}, menu.root, files.picks, input, tag("div", "ds-composer-foot", {}, attach, files.picker, note("Enter 发送，Shift+Enter 换行，@ 点名 AI 或项目"), tag("span", "spacer"), send));
const tabs = tag("nav", "ds-tabs", { "aria-label": "看哪些" });
const side = tag("div", "lab-side-body");
const settings = settingsPanel({ ask, post, go, render });
/** 顶栏、设置分类和来信都能从网址直接打开。 */
let where = location.hash.slice(1);
let conversationPage = "";
const views = tag("nav", "ds-tabs lab-views", { "aria-label": "看对话还是别的页" });
const itemOf = (id: string, item: string | number) => fetch(`/api/page?id=${id}&item=${encodeURIComponent(item)}`, { signal: AbortSignal.timeout(10_000) }).then(answer => answer.ok ? answer.json() : undefined, () => undefined);
const board = boardPanel({
  projects: () => state?.pages.find(page => page.id === "projects")?.view as ProjectsView | undefined,
  create: async (draft, report) => {
    const result = await ask("page", { id: "issues", act: "create", ...draft }, report);
    if (!result) return;
    say(typeof result.warning === "string" ? result.warning : "");
    return Number(result.created);
  },
  retry: agent => post("page", { id: "issues", act: "retry", agent }),
  move: (issues, to, from) => post("page", { id: "issues", act: "move", issues, to, from }),
  reorder: (issue, target, side) => post("page", { id: "issues", act: "reorder", issue, target, side }),
  archive: params => itemOf("issues", "archive?" + params),
  detail: item => itemOf("issues", item),
  picked: () => layout(),
});
const projects = projectsPanel({ send: body => post("page", { id: "projects", ...body }), detail: id => itemOf("projects", id), picked: () => layout() });
/** 插件的页，按编号。 */
const panels: Record<string, { root: HTMLElement; side: HTMLElement; open(): boolean; show(view: unknown): void }> = { diary: dailyPanel(day => itemOf("diary", day)), projects: { ...projects, show: view => projects.show(view as ProjectsView) }, issues: { ...board, show: view => board.show(view as Board) } };
/** 在别的页上时，它最后说的那句，点了回到对话。 */
const last = tag("button", "lab-last", { type: "button" });
last.onclick = () => go(conversationPage);
function go(to: string): void {
  const returning = chat.root.hidden;
  where = to;
  history.replaceState(null, "", location.pathname + location.search + (to ? `#${to}` : ""));
  render();
  if (returning && !chat.root.hidden) chat.bottom();
}
window.addEventListener("hashchange", () => { where = location.hash.slice(1); render(); });
/** 插件的页要地方，没点开哪个的时候右边整栏让出来。 */
function layout(): void {
  const panel = Object.values(panels).find(one => !one.root.hidden), on = !!panel || !settings.root.hidden;
  chat.root.hidden = chat.search.hidden = tabs.hidden = side.hidden = on;
  last.hidden = !on || !last.textContent;
  aside.hidden = !settings.root.hidden || (!!panel && !panel.open());
  for (const one of Object.values(panels)) one.side.hidden = one !== panel;
  app.dataset.wide = String(aside.hidden);
}

const theme = tag("button", "ds-icon-btn", { type: "button", "aria-label": "切换深浅色" });
function paintTheme(value: string): void {
  document.documentElement.dataset.theme = value;
  theme.replaceChildren(icon(value === "dark" ? "sun" : "moon", 15));
}
paintTheme(localStorage.getItem("lab-theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
theme.onclick = () => { const value = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; localStorage.setItem("lab-theme", value); paintTheme(value); };

const app = document.getElementById("app")!;
const aside = tag("aside", "lab-side", {}, tabs, side, ...Object.values(panels).map(one => one.side));
for (const one of Object.values(panels)) one.root.hidden = true;
const stopAll = button("全停", () => post("stop", { ref: "all" }), { icon: "circle-stop", danger: true, title: "停下所有在办的事，不经过模型" });
app.className = "lab";
app.hidden = true;
app.append(
  tag("header", "lab-top", {},
    tag("div", "lab-brand", {}, tag("strong", "", {}, "玄武")), views,
    clock, status, tag("span", "spacer"), trial, tools,
    stopAll, theme),
  tag("main", "lab-main bg-grid-tech", {}, chat.search, chat.root, settings.root, ...Object.values(panels).map(one => one.root), tag("div", "lab-bottom", {}, last, desk, problem, composer)), aside);
layout();

composer.onsubmit = async event => {
  event.preventDefault();
  const text = input.value.trim();
  const mine = files.drafts;
  if ((!text && !mine.length) || sending) return;
  if (mine.some(draft => !draft.id)) return say(mine.some(draft => draft.problem) ? "有附件没传上去，去掉它再发" : "附件还在传，传完再发");
  sending = true;
  const ok = await post("say", { text, files: mine.map(draft => draft.id), key: crypto.randomUUID() });
  sending = false;
  if (!ok) return;
  if (input.value.trim() === text) input.value = "";
  chat.bottom();
  files.drop(...mine);
};
attach.onclick = () => files.picker.click();
input.onpaste = files.paste;
document.ondragover = event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); };
document.ondrop = event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  if (!composer.hidden && !document.querySelector("dialog[open]")) files.add(event.dataTransfer.files);
};
input.onkeydown = event => { if (menu.key(event)) return; if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); composer.requestSubmit(); } };

function render(): void {
  const s = state;
  if (!s) return;
  const tone = !linked || s.problem ? "error" : s.thinking || s.forwarding ? "running" : "idle";
  const word = !linked ? "断开了" : s.problem ? "模型出错" : s.thinking ? `在想${s.thinking.from === "owner" ? "" : `：${s.thinking.name}`}` : s.forwarding ? "在拨钟" : "闲着";
  paint(status, [tone, word], () => { status.dataset.tone = tone; return [tag("span", "", { title: word }, word)]; });
  app.hidden = false;
  clock.hidden = trial.hidden = tools.hidden = s.real || !!s.onboarding;
  views.hidden = stopAll.hidden = composer.hidden = desk.hidden = !!s.onboarding;
  if (s.onboarding) {
    settings.show(s, undefined, draft?.edit);
    for (const panel of Object.values(panels)) panel.root.hidden = true;
    layout();
    last.hidden = true;
    if (draft) { restore(draft); draft = undefined; }
    return;
  }
  paint(speed, s.forwarding, () => ([["10 分钟", { minutes: 10 }], ["1 小时", { minutes: 60 }], ["1 天", { minutes: 1440 }], ["下一件事", { to: "next" }]] as const)
    .map(([text, body]) => button(text, () => post("forward", body), { icon: "fast-forward", small: true, off: s.forwarding, title: body && "to" in body ? "一直拨到有新动静，最多 7 天" : `把玄武的钟拨快 ${text}` })));
  const pages = s.pages.filter(one => panels[one.id]);
  const category = settingsRoute(where, s);
  const active = category ? "settings" : pages.find(page => page.id === where)?.id ?? "";
  if (!active) conversationPage = where === "letters" && s.letters ? "letters" : "";
  const attention = needsAttention(s);
  paint(views, [active, attention, pages.map(one => [one.id, one.name])], () =>
    [["", "对话"], ...pages.map(one => [one.id, one.name]), ["settings", "设置"]].map(([id, text]) => {
      const dot = id === "settings" && attention && tag("span", "lab-dot", { "aria-hidden": "true" });
      const one = tag("button", "", { type: "button", ...(active === id ? { "aria-current": "page" } : {}) }, text, dot);
      if (dot) one.title = "有事等你处理";
      one.onclick = () => { if (active !== id) go(id || conversationPage); };
      return one;
    }));
  settings.show(s, category, draft?.edit);
  for (const [id, one] of Object.entries(panels)) {
    const page = pages.find(row => row.id === id);
    one.root.hidden = !page || where !== id;
    if (page && !one.root.hidden) one.show(page.view);
  }
  const heard = s.talk.findLast(line => line.how !== "owner"), said = heard?.text.replace(/\s+/g, " ").slice(0, 200) ?? "";
  last.textContent = s.thinking?.from === "owner" ? "玄武正在想" : heard?.how === "system" ? said : said && `玄武：${said}`;
  layout();
  chat.show(s);
  if (paint(desk, [s.asks, s.approvers, s.waiting, s.spokeIn, s.grants.filter(row => row.state === "card")], () => deskCards(s))) chat.resized();
  if (!active) {
    const letters = conversationPage === "letters" && s.letters;
    paint(tabs, [conversationPage, !!s.letters], () => {
      const tab = (id: string, text: string) => {
        const one = tag("button", "", { type: "button", ...(conversationPage === id ? { "aria-current": "page" } : {}) }, text);
        one.onclick = () => { if (id !== conversationPage) go(id); };
        return one;
      };
      return [tab("", "在办"), s.letters && tab("letters", "来信")];
    });
    if (letters) {
      if (draft?.edit === "care") editingCare = true;
      paint(side, ["letters", editingCare || letters], () => lettersTab(letters));
    } else {
      editingCare = false;
      paint(side, ["todo", s.todos, s.jobs, s.alarms], () => todoTab(s));
    }
  }
  if (draft) { restore(draft); draft = undefined; }
  tickClock();
  reportSeen(s);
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
    at.textContent = left ? `${left} 秒后开始` : "马上开始";
  }
}

/** 真画到屏幕上、页面也开在眼前，才告诉玄武“看见了”，倒计时从这时起数。 */
function reportSeen(s: State): void {
  if (document.visibilityState !== "visible") return;
  const fresh = [...s.waiting, ...s.grants.filter(row => row.state === "card")].filter(item => !item.seen).map(item => item.ref);
  for (const ref of [...reported]) if (!fresh.includes(ref)) reported.delete(ref);
  const refs = fresh.filter(ref => !reported.has(ref));
  if (!refs.length) return;
  for (const ref of refs) reported.add(ref);
  requestAnimationFrame(() => requestAnimationFrame(async () => { if (!await post("shown", { refs })) for (const ref of refs) reported.delete(ref); }));
}

function card(ref: string, tone: string, kind: string, title: string, details: Kid[], actions: Kid[]): HTMLElement {
  // 第一行是大白话，后面跟着的是原文和命令。
  const [first, ...rest] = title.split("\n");
  return tag("article", "ds-request-card", { "data-tone": tone, "data-ref": ref },
    tag("span", "dot"), tag("div", "", {}, tag("div", "kind", {}, `${kind} · ${ref}`), tag("div", "title", {}, first), rest.length ? code(rest.join("\n")) : null, ...details), tag("div", "actions", {}, ...actions));
}
const detail = (text: string) => text ? tag("div", "detail", {}, text) : null;

/** 真用时网页上点不了同意：玄武能用主人的 Chrome，网页上的按钮它也按得到。 */
const agree = (s: State, ref: string) => s.approvers ? null : button("同意", () => post("card", { ref, ok: true }), { icon: "check", small: true });
const elsewhere = (s: State) => s.approvers && detail(s.approvers.length ? `同意要在${s.approvers.join("、")}上点` : "同意要在桌宠或手机上点。还没配，先到“设备”里配一台");

function deskCards(s: State): Kid[] {
  const cards = s.waiting.map(item => {
    const stop = (text = "取消") => button(text, () => post("cancel", { ref: item.ref }), { icon: "x", danger: true, small: true });
    const why = [detail(item.cause), detail(item.note)];
    if (item.kind === "countdown") {
      const left = tag("strong", "lab-left", item.dueAt === null ? {} : { "data-due": String(item.dueAt) }, s.spokeIn && s.spokeIn !== "网页" ? `你是在${s.spokeIn}上说的，那边看到了才开始数` : "准备开始");
      return card(item.ref, "warn", "倒计时", item.text, [left, ...why], [stop()]);
    }
    if (item.kind === "card") return card(item.ref, "warn", "等你点", item.text, [...why, elsewhere(s)], [
      agree(s, item.ref), button("不做", () => post("card", { ref: item.ref, ok: false }), { icon: "x", small: true })]);
    if (item.kind === "held") return card(item.ref, "idle", "按住了", item.text, [detail("你说了话，它读完再决定。还没有做"), ...why], [stop()]);
    if (item.kind === "later") return card(item.ref, "idle", "先定好的", item.text, [detail(item.when || (item.dueAt ? `${dayText(item.dueAt)} ${clockText(item.dueAt)} 自动做` : "")), ...why], [stop()]);
    if (item.kind === "started") return card(item.ref, "warn", "在做", item.text, why, []);
    return card(item.ref, "error", "结果不清楚", item.text, [detail("动手了，没拿到回执。它会去查，查不清会问你"), ...why], []);
  });
  return [...s.asks.map(row => card(row.ref, "warn", "网页上要改", row.text, [elsewhere(s)], [button("算了", () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })])), ...cards, ...s.grants.filter(row => row.state === "card").map(row => card(row.ref, "warn", "长期授权，点了才生效", row.text, [elsewhere(s)], [
    agree(s, row.ref), button("不要", () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })]))];
}

const stopOf = (ref: string) => button("停", () => post("stop", { ref }), { icon: "circle-stop", small: true, title: `停掉 ${ref} 和它下面的事，不经过模型` });

function todoTab(s: State): Kid[] {
  const open = s.todos.filter(todo => todo.state === "open");
  return [
    section(`在办 ${open.length}`, open.map(todo => row(`${todo.ref} ${todo.title}`, [
      note(`${todo.by === "主人" ? "你交代的" : `${todo.by}提的`}${todo.nextAt ? `，${dayText(todo.nextAt)} ${clockText(todo.nextAt)} 再看` : ""}`), todo.next ? note(`下一步：${todo.next}`) : null, todo.known ? note(`知道的：${todo.known}`) : null,
    ], [stopOf(todo.ref)])), "没有在办的事"),
    section("派出去的活", s.jobs.map(job => row(`${job.ref} ${job.task}`, [note(`${dayText(job.startedAt)} ${clockText(job.startedAt)} 开始${job.progress ? `，${job.progress}` : ""}${s.real ? "" : "。活是假的，结果到“模拟外面”里填"}`)], [stopOf(job.ref)])), "没有在跑的活"),
    section("闹钟和提醒", s.alarms.map(alarm => row(`${dayText(alarm.at)} ${clockText(alarm.at)}`, [note(`${alarm.text}${alarm.repeat ? `（${{ daily: "每天", weekly: "每周", monthly: "每月" }[alarm.repeat] ?? alarm.repeat}）` : ""}${alarm.paused ? "（暂停了）" : ""}`)], [button("取消", () => post("stop", { ref: alarm.ref }), { icon: "x", small: true })], alarm.paused)), "没有定好的闹钟"),
    section("办完的和停掉的", s.todos.filter(todo => todo.state !== "open").map(todo => row(`${todo.ref} ${todo.title}`, [note(todo.state === "done" ? "办完了" : "停了，要接着办就跟它说")], [], true)), "还没有"),
  ];
}

const ROUTE: Record<string, string> = { sorting: "在分", wake: "叫醒了它", report: "等着进汇报", reported: "汇报过了", keep: "只存着" };
function lettersTab(letters: NonNullable<State["letters"]>): Kid[] {
  const line = (item: typeof letters.list[number]) => row(`${item.name}：${item.text}`, [note(`${dayText(item.at)} ${clockText(item.at)}，${item.from}；${ROUTE[item.to]}${item.why ? `，${item.why}` : ""}`)],
    item.to === "wake" || item.to === "sorting" ? [] : [button("叫它看", () => post("wake", { id: item.id }), { small: true, title: "这封还是交给它办" })], item.to === "keep");
  return [
    section("什么该叫我", [editingCare ? editor("care", "改什么该叫我", letters.care, 8, text => post("care", { text }), () => { editingCare = false; render(); })
      : tag("div", "lab-habits", {}, letters.care ? prose(letters.care) : note("还没写。例如：客户 A 的任何变化都告诉我；项目丙我不管了。也可以直接跟它说"), button("改", async () => { editingCare = true; render(); }, { small: true }))], ""),
    section("别人的来信", letters.list.map(line), "还没有。别人说的话先分一遍：该办的叫醒它，不急的攒进早晚 8 点的汇报，别的只存着"),
  ];
}

/** 填码的一栏。send 返回要告诉主人的毛病，空着就是成了。 */
function codeForm(title: string, words: string, command: string, go: string, send: (code: string) => Promise<string>, cancel?: () => void): { form: HTMLFormElement; box: HTMLInputElement } {
  const box = tag("input", "ds-input", { maxlength: "20", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", "aria-label": "一次性的码" });
  const wrong = tag("p", "lab-problem", { role: "alert" });
  wrong.hidden = true;
  const form = tag("form", "lab-gate", {}, tag("h1", "", {}, title), note(words),
    tag("code", "lab-code", {}, command), tag("div", "lab-actions", {}, button("复制", () => navigator.clipboard.writeText(command), { small: true })),
    tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, "一次性的码"), box), wrong,
    tag("div", "lab-actions", {}, tag("button", "ds-btn ds-btn--primary", { type: "submit" }, go), cancel ? button("取消", async () => cancel(), {}) : null));
  form.onsubmit = async event => { event.preventDefault(); wrong.textContent = await send(box.value); wrong.hidden = !wrong.textContent; };
  return { form, box };
}

/** 还没有能点同意的桌宠或手机：要一个终端里拿的码。取消就返回空。 */
function codeFrom(command: string, why: string): Promise<string | undefined> {
  return new Promise(yes => {
    const end = (code?: string) => { over.remove(); yes(code); };
    const { form, box } = codeForm("要确认是你本人", `${why}。在玄武这台电脑上打开你自己的终端，运行下面这行，把出来的码填进来。`, command, "继续", async code => { if (!code.trim()) return "还没填"; end(code); return ""; }, () => end());
    const over = tag("div", "lab-gate-page lab-over", { role: "dialog", "aria-modal": "true", "aria-label": "要确认是你本人" }, form);
    over.onkeydown = event => { if (event.key === "Escape") end(); };
    document.body.append(over);
    box.focus();
  });
}

/** 还没认过这个浏览器：整页只有填码的一栏。 */
function gate(command: string): void {
  draft = undefined;
  const { form, box } = codeForm("这个浏览器还没认过", "在玄武这台电脑上打开你自己的终端，运行下面这行，把出来的码填进来。认一次就记住了。", command, "进入", async code => {
    const answer = await fetch("/api/enter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => undefined);
    if (answer?.ok) { location.reload(); return ""; }
    return (await answer?.json().catch(() => undefined) as { error?: string } | undefined)?.error ?? "连不上玄武，看看它还在不在跑";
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
  got: text => { linked = true; state = JSON.parse(text) as State; render(); },
  // 玄武重启过的话，摆出来的要重新报一遍。
  lost: () => { linked = false; reported.clear(); render(); },
  stranger: gate,
  later: work => void setTimeout(work, 1500),
});
void link();
document.addEventListener("visibilitychange", () => { render(); void link(); });
setInterval(tickClock, 250);
