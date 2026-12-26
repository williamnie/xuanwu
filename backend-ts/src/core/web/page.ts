/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Board } from "../packages/issues/issues.ts";
import { boardPanel } from "./board.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, qrCode, tag } from "./dom.ts";
import { mentionAt, pick } from "./mention.ts";
import type { State } from "./state.ts";

/** 页面不记事：来一份快照就照着摆一遍，按钮都是发一个请求。 */
let state: State | undefined;
let linked = false;
let sending = false;
let tab: "todo" | "letters" | "memory" | "skills" | "mcp" | "files" | "plugins" | "devices" | "grant" | "journal" | "world" = "todo";
/** 正在改的那一条。改的时候这一栏不重画，免得把写到一半的字冲掉。 */
let editing = "";
/** 刚配的那台。凭据只在这里露一次，连上或者收起就没了。 */
let pairing: { name: string; kind: State["devices"][number]["kind"]; uri: string } | undefined;
const reported = new Set<string>();
const painted = new Map<string, string>();

const post = async (path: string, body: unknown): Promise<boolean> => !!await ask(path, body);
async function ask(path: string, body: unknown): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetch(`/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({})) as { error?: string; command?: string };
    if (response.status === 401) void begin();
    if (response.status === 428) {
      const given = await codeFrom(answer.command ?? "", answer.error ?? "");
      return given ? await ask(path, { ...body as object, code: given }) : undefined;
    }
    say(response.ok ? "" : answer.error ?? "没办成");
    return response.ok ? answer : undefined;
  } catch { say("连不上玄武，看看它还在不在跑"); return undefined; }
}
const say = (text: string) => { problem.textContent = text; problem.hidden = !text; };

// —— 固定的骨架，输入框都在这里，重画时不会动到它们 ——
const about = note("");
const clock = tag("time", "lab-clock");
const status = tag("span", "ds-status-pill");
const speed = tag("div", "lab-speed");
const talk = tag("section", "lab-talk", { "aria-label": "对话", "aria-live": "polite" });
const desk = tag("section", "lab-desk", { "aria-label": "等着你的" });
const problem = tag("p", "lab-problem", { role: "alert" });
problem.hidden = true;
const input = tag("textarea", "", { placeholder: "跟玄武说点什么", "aria-label": "跟玄武说点什么", rows: "2", role: "combobox", "aria-autocomplete": "list", "aria-controls": "lab-mention", "aria-expanded": "false" });
const send = tag("button", "ds-send", { type: "submit", "aria-label": "发送" }, icon("send", 14));
/** 选好还没发出去的，选中就开始传。 */
interface Draft { file: File; look?: string; id?: string; problem?: string }
let drafts: Draft[] = [];
const picks = tag("div", "lab-picks", { "aria-label": "要发的附件" });
picks.hidden = true;
const picker = tag("input", "", { type: "file", multiple: "", hidden: "" });
const attach = tag("button", "ds-icon-btn", { type: "button", title: "加图片或文件，也可以直接粘贴、拖进来", "aria-label": "加图片或文件" }, icon("paperclip", 14));
/** 打 @ 弹出来的：点名派给哪个代码 AI。 */
interface Agent { id: string; name: string; problem: string | null }
const menu = tag("div", "lab-mention", { role: "listbox", id: "lab-mention", "aria-label": "派给谁" });
menu.hidden = true;
let agents: Agent[] = [], shown: Agent[] = [], chosen = 0;
const composer = tag("form", "ds-composer lab-composer", {}, menu, picks, input, tag("div", "ds-composer-foot", {}, attach, picker, note("Enter 发送，Shift+Enter 换行，@ 点名派给谁"), tag("span", "spacer"), send));
const tabs = tag("nav", "ds-tabs", { "aria-label": "看哪些" });
const side = tag("div", "lab-side-body");
const world = worldForms();
/** 现在看的是对话还是看板。记在网址里，刷新还在原处。 */
let where = location.hash.slice(1);
const views = tag("nav", "ds-tabs lab-views", { "aria-label": "看对话还是看板" });
const board = boardPanel({
  move: (id, to) => post("page", { id: "issues", act: "move", issues: [id], to }),
  detail: item => fetch(`/api/page?id=issues&item=${item}`).then(answer => answer.ok ? answer.json() : undefined, () => undefined),
  picked: () => layout(),
});
/** 在看板上时，它最后说的那句，点了回到对话。 */
const last = tag("button", "lab-last", { type: "button" });
last.onclick = () => go("");
function go(to: string): void { where = to; history.replaceState(null, "", to ? `#${to}` : location.pathname); render(); if (!to) talk.scrollTop = talk.scrollHeight; }
/** 看板要地方，没点开哪个的时候右边整栏让出来。 */
function layout(): void {
  const on = !board.root.hidden;
  talk.hidden = tabs.hidden = side.hidden = on;
  last.hidden = !on || !last.textContent;
  aside.hidden = on && !board.open();
  board.side.hidden = !on;
  document.getElementById("app")!.dataset.wide = String(aside.hidden);
}

const theme = tag("button", "ds-icon-btn", { type: "button", "aria-label": "切换深浅色" });
function paintTheme(value: string): void {
  document.documentElement.dataset.theme = value;
  theme.replaceChildren(icon(value === "dark" ? "sun" : "moon", 15));
}
paintTheme(localStorage.getItem("lab-theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
theme.onclick = () => { const value = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; localStorage.setItem("lab-theme", value); paintTheme(value); };

const aside = tag("aside", "lab-side", {}, tabs, side, board.side);
board.root.hidden = true;
document.getElementById("app")!.className = "lab";
document.getElementById("app")!.append(
  tag("header", "lab-top", {},
    tag("div", "lab-brand", {}, tag("strong", "", {}, "玄武"), about), views,
    clock, status, tag("span", "spacer"), speed,
    button("全停", () => post("stop", { ref: "all" }), { icon: "circle-stop", danger: true, title: "停下所有在办的事，不经过模型" }), theme),
  tag("main", "lab-main bg-grid-tech", {}, talk, board.root, tag("div", "lab-bottom", {}, last, desk, problem, composer)), aside);
layout();

composer.onsubmit = async event => {
  event.preventDefault();
  const text = input.value.trim();
  const mine = drafts;
  if ((!text && !mine.length) || sending) return;
  if (mine.some(draft => !draft.id)) return say(mine.some(draft => draft.problem) ? "有附件没传上去，去掉它再发" : "附件还在传，传完再发");
  sending = true;
  const ok = await post("say", { text, files: mine.map(draft => draft.id), key: crypto.randomUUID() });
  sending = false;
  if (!ok) return;
  if (input.value.trim() === text) input.value = "";
  follow = true;
  for (const draft of mine) drop(draft);
};
function drop(draft: Draft): void { if (draft.look) URL.revokeObjectURL(draft.look); drafts = drafts.filter(one => one !== draft); paintPicks(); }
function add(files: Iterable<File>): void {
  const room = 10 - drafts.length;
  const list = [...files];
  if (list.length > room) say("一句话最多带 10 个附件，多出来的没加");
  for (const file of list.slice(0, room)) {
    const draft: Draft = { file, look: /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : undefined };
    drafts.push(draft);
    const form = new FormData();
    form.append("file", file);
    void fetch("/api/upload", { method: "POST", body: form }).then(async response => {
      const answer = await response.json() as { id?: string; error?: string };
      if (answer.id) draft.id = answer.id; else draft.problem = answer.error ?? "没传上去";
    }).catch(() => { draft.problem = "没传上去"; }).finally(paintPicks);
  }
  paintPicks();
}
/** 一个附件的小卡：图看得到，文件看得到类型和名字。 */
function thumb(name: string, look: string | undefined): Kid[] {
  return [look ? tag("img", "", { src: look, alt: name }) : tag("span", "lab-file", {}, icon("file-text", 16), tag("span", "ds-mono-label", {}, /\.([^.]{1,5})$/.exec(name)?.[1] ?? "文件")), tag("span", "lab-pick-name", {}, name)];
}
function paintPicks(): void {
  picks.hidden = !drafts.length;
  picks.replaceChildren(...drafts.map(draft => {
    const off = tag("button", "ds-icon-btn", { type: "button", "aria-label": `去掉 ${draft.file.name}` }, icon("x", 13));
    off.onclick = () => drop(draft);
    return tag("div", "lab-pick", { title: draft.problem ?? draft.file.name, "data-state": draft.problem ? "error" : draft.id ? "ready" : "sending" }, ...thumb(draft.problem ?? draft.file.name, draft.look), off);
  }));
}
attach.onclick = () => picker.click();
picker.onchange = () => { add(picker.files ?? []); picker.value = ""; };
input.onpaste = event => { const files = event.clipboardData?.files; if (files?.length) { event.preventDefault(); add(files); } };
document.ondragover = event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); };
document.ondrop = event => { if (event.dataTransfer?.files.length) { event.preventDefault(); add(event.dataTransfer.files); } };
function closeMenu(): void { menu.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); }
function paintMenu(): void {
  const at = mentionAt(input.value, input.selectionStart);
  shown = at ? pick(agents, at.word) : [];
  if (!shown.length) return closeMenu();
  chosen = Math.min(chosen, shown.length - 1);
  menu.replaceChildren(...shown.map((agent, i) => {
    const row = tag("div", "lab-mention-row", { role: "option", id: `lab-mention-${i}`, "aria-selected": String(i === chosen), "aria-disabled": String(!!agent.problem) },
      tag("strong", "", {}, agent.name), tag("code", "", {}, `@${agent.id}`), agent.problem ? note(`现在用不了：${agent.problem}`) : null);
    row.onpointerdown = event => { event.preventDefault(); choose(agent); };
    return row;
  }));
  menu.hidden = false;
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-activedescendant", `lab-mention-${chosen}`);
  menu.children[chosen].scrollIntoView({ block: "nearest" });
}
function choose(agent: Agent): void {
  const next = mentionAt(input.value, input.selectionStart)?.put(agent.id);
  if (next) { input.value = next.text; input.setSelectionRange(next.caret, next.caret); }
  closeMenu();
}
let asked = false;
input.oninput = () => {
  const open = !!mentionAt(input.value, input.selectionStart);
  // 每次重新打 @ 都问一遍，刚装上、刚修好的也看得到。
  if (open && !asked) void fetch("/api/agents").then(answer => answer.json()).then(list => { agents = list as Agent[]; paintMenu(); }, () => undefined);
  asked = open;
  chosen = 0;
  paintMenu();
};
input.onblur = closeMenu;
input.onclick = () => { if (!menu.hidden) paintMenu(); };
/** 选单开着时，上下、回车、Tab、Esc 归它管。 */
function menuKey(event: KeyboardEvent): boolean {
  if (menu.hidden || event.isComposing) return false;
  const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (move) { chosen = (chosen + move + shown.length) % shown.length; paintMenu(); }
  else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") choose(shown[chosen]);
  else if (event.key === "Escape") closeMenu();
  else return false;
  event.preventDefault();
  return true;
}
input.onkeydown = event => { if (menuKey(event)) return; if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); composer.requestSubmit(); } };
let follow = true;
talk.onscroll = () => { follow = talk.scrollHeight - talk.scrollTop - talk.clientHeight < 80; };

/** 内容没变就不重画，免得点到一半按钮没了。 */
function paint(where: HTMLElement, key: string, data: unknown, draw: () => Kid[]): boolean {
  const text = JSON.stringify(data);
  if (painted.get(key) === text) return false;
  painted.set(key, text);
  where.replaceChildren(...draw().filter((kid): kid is Node | string => !!kid));
  return true;
}

function render(): void {
  const s = state;
  if (!s) return;
  const tone = !linked || s.problem ? "error" : s.thinking || s.forwarding ? "running" : "idle";
  const word = !linked ? "断开了" : s.problem ? "模型出错" : s.thinking ? `在想${s.thinking.from === "owner" ? "" : `：${s.thinking.name}`}` : s.forwarding ? "在拨钟" : "闲着";
  paint(status, "status", [tone, word], () => { status.dataset.tone = tone; return [word]; });
  about.textContent = s.real ? "" : "对外动作全是假的";
  speed.hidden = s.real;
  paint(speed, "speed", s.forwarding, () => ([["10 分钟", { minutes: 10 }], ["1 小时", { minutes: 60 }], ["1 天", { minutes: 1440 }], ["下一件事", { to: "next" }]] as const)
    .map(([text, body]) => button(text, () => post("forward", body), { icon: "fast-forward", small: true, off: s.forwarding, title: body && "to" in body ? "一直拨到有新动静，最多 7 天" : `把玄武的钟拨快 ${text}` })));
  const page = s.pages.find(one => one.id === "issues");
  views.hidden = !page;
  if (page) paint(views, "views", [where, page.name], () => [["", "对话"], [page.id, page.name]].map(([id, text]) => {
    const one = tag("button", "", { type: "button", ...(where === id ? { "aria-current": "page" } : {}) }, text);
    one.onclick = () => go(id);
    return one;
  }));
  board.root.hidden = !page || where !== page.id;
  if (page && !board.root.hidden) board.show(page.view as Board);
  const heard = s.talk.findLast(line => line.how !== "owner"), said = heard?.text.replace(/\s+/g, " ").slice(0, 200) ?? "";
  last.textContent = s.thinking?.from === "owner" ? "玄武正在想" : heard?.how === "system" ? said : said && `玄武：${said}`;
  layout();
  if (paint(talk, "talk", [s.talk, s.thinking, s.problem], () => talkLines(s)) && follow) talk.scrollTop = talk.scrollHeight;
  if (paint(desk, "desk", [s.asks, s.approvers, s.waiting, s.spokeIn, s.grants.filter(row => row.state === "card")], () => deskCards(s)) && follow) talk.scrollTop = talk.scrollHeight;
  paint(tabs, "tabs", [tab, s.todos.filter(t => t.state === "open").length], () => ([["todo", "在办"], ["letters", "来信"], ["memory", "记忆"], ["skills", "技能"], ["mcp", "MCP"], ["files", "文件"], ["plugins", "插件"], ["devices", "设备"], ["grant", "授权"], ["journal", "流水"], ["world", "模拟外面"]] as const).filter(([id]) => id === "world" ? !s.real : (id !== "files" || s.files) && (id !== "letters" || s.letters) && (id !== "mcp" || s.mcp)).map(([id, text]) => {
    const one = tag("button", "", { type: "button", ...(tab === id ? { "aria-current": "page" } : {}) }, text);
    one.onclick = () => { tab = id; editing = ""; render(); };
    return one;
  }));
  if (tab === "world") paint(side, "side", "world", () => [world.root]);
  else if (tab === "todo") paint(side, "side", [tab, s.todos, s.jobs, s.alarms], () => todoTab(s));
  else if (tab === "letters" && s.letters) paint(side, "side", editing ? [tab, editing] : [tab, s.letters], () => lettersTab(s.letters!));
  else if (tab === "memory") paint(side, "side", editing ? [tab, editing] : [tab, s.memory, s.habits], () => memoryTab(s));
  else if (tab === "skills") paint(side, "side", [tab, s.skills], () => skillsTab(s.skills));
  else if (tab === "mcp" && s.mcp) paint(side, "side", editing ? [tab, editing] : [tab, s.mcp], () => mcpTab(s.mcp!));
  else if (tab === "files" && s.files) paint(side, "side", editing ? [tab, editing] : [tab, s.files], () => filesTab(s.files!));
  else if (tab === "devices") paint(side, "side", [tab, editing, pairing, s.devices], () => devicesTab(s));
  else if (tab === "plugins") paint(side, "side", editing ? [tab, editing] : [tab, s.plugins], () => pluginsTab(s));
  else if (tab === "grant") paint(side, "side", [tab, s.grants], () => grantTab(s));
  else paint(side, "side", [tab, s.journal, s.tokensToday], () => journalTab(s));
  if (pairing && s.devices.some(device => device.name === pairing!.name && !device.waiting)) { pairing = undefined; if (tab === "devices") return render(); }
  world.jobs(s.jobs);
  tickClock();
  reportSeen(s);
}

const now = () => Date.now() + (state?.skew ?? 0);
function tickClock(): void {
  if (!state) return;
  clock.textContent = `${dayText(now())} ${clockText(now(), true)}`;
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

function talkLines(s: State): Kid[] {
  const lines: Kid[] = [];
  let day = "";
  for (const line of s.talk) {
    if (dayText(line.at) !== day) lines.push(tag("div", "lab-day ds-mono-label", {}, day = dayText(line.at)));
    const time = tag("time", "ds-mono-label", {}, clockText(line.at));
    if (line.how === "owner") lines.push(tag("article", "lab-mine", {}, tag("div", "ds-bubble ds-bubble--user", {}, time, line.from === "网页" ? null : tag("span", "ds-mono-label lab-from", {}, line.from), filesIn(line), line.text ? prose(line.text) : null)));
    else if (line.how === "system") lines.push(tag("article", "lab-system", {}, time, prose(line.text)));
    else lines.push(tag("article", "lab-line", {},
      tag("div", "ds-msg-head", {}, tag("span", "ds-role", {}, { reply: "玄武", proactive: "玄武主动说", reminder: "提醒" }[line.how] ?? line.how), time),
      prose(line.text), line.how === "reminder" || (!line.did.length && line.how !== "reply") ? null : didList(line.did)));
  }
  if (!s.talk.length) lines.push(tag("div", "lab-empty", {}, icon("message-square", 34), tag("p", "", {}, s.real ? "跟它说件事，它会记着、去查、到点来找你" : "说一件要跟几天的事，再把钟拨快，看它自己回来")));
  if (s.thinking?.from === "owner") lines.push(tag("div", "lab-thinking", {}, tag("span", "ds-spinner"), note(s.thinking.tools ? `正在想，已用 ${s.thinking.tools} 个工具` : "正在想")));
  if (s.problem) lines.push(tag("article", "ds-bubble ds-bubble--error lab-line", {}, prose(`模型出错：${s.problem}\n你的话收着了，恢复了接着办。`)));
  return lines;
}

const filesIn = (line: State["talk"][number]) => line.files.length ? tag("div", "lab-picks", {}, ...line.files.map(file => tag("a", "lab-pick", { href: `/api/file/${file.id}`, target: "_blank", rel: "noopener", title: file.name }, ...thumb(file.name, file.kind === "image" ? `/api/file/${file.id}` : undefined)))) : null;

/** 这一回合真做了什么，由程序列，不听它自己说。 */
function didList(did: string[]): HTMLElement {
  if (!did.length) return note("这一回合没有动手做什么");
  return tag("details", "lab-did", {}, tag("summary", "", {}, `这一回合做了 ${did.length} 件`), tag("ul", "", {}, ...did.map(text => tag("li", "", {}, text))));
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

const section = (title: string, rows: HTMLElement[], empty: string) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...(rows.length ? rows : [note(empty)]));
const row = (title: string, details: Kid[], actions: HTMLElement[] = [], faint = false) =>
  tag("div", faint ? "lab-row lab-row--faint" : "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, title), ...details), ...actions);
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

/** 点“改”以后，那一条换成输入框。 */
function editor(id: string, title: string, value: string, rows: number, save: (text: string) => Promise<boolean>): HTMLElement {
  const box = tag("textarea", "ds-textarea", { rows: String(rows), "aria-label": title });
  box.value = value;
  const done = () => { editing = ""; render(); };
  return tag("div", "lab-field", {}, box, tag("div", "lab-actions", {},
    button("保存", async () => { if (await save(box.value)) done(); }, { icon: "check", small: true }), button("取消", async () => done(), { icon: "x", small: true })));
}
const edit = (id: string) => button("改", async () => { editing = id; render(); }, { small: true });

function memoryTab(s: State): Kid[] {
  const rows = (kind: "owner" | "fact") => s.memory.filter(item => item.kind === kind).map(item => editing === item.ref
    ? editor(item.ref, `改 ${item.ref}`, item.text, 3, text => post("memory", { ref: item.ref, text }))
    : row(item.text, [note(`${item.source}，${dayText(item.at)}`)], [edit(item.ref), button("删", () => post("memory", { ref: item.ref }), { icon: "x", small: true })]));
  return [
    section("关于你", rows("owner"), "还没记什么。这里的它每次都看得到"),
    section("别的事", rows("fact"), "还没有。这里的它要用时才去翻"),
    section("你的习惯", [editing === "habits" ? editor("habits", "改习惯", s.habits, 16, text => post("habits", { text }))
      : tag("div", "lab-habits", {}, prose(s.habits), edit("habits"))], ""),
  ];
}

const code = (text: string) => tag("pre", "lab-code lab-code--lines", {}, text);
/** 点开才去拿的一个文件。 */
function fileOf(skill: string, file: string): HTMLElement {
  const box = tag("details", "lab-did", {}, tag("summary", "", {}, file));
  box.ontoggle = async () => {
    if (!box.open || box.children.length > 1) return;
    const answer = await fetch(`/api/skill?name=${encodeURIComponent(skill)}&file=${encodeURIComponent(file)}`).then(got => got.text(), () => "连不上玄武");
    if (box.children.length < 2) box.append(code(answer));
  };
  return box;
}
const skillsTab = (skills: State["skills"]): Kid[] => [section(`会的技能 ${skills.filter(skill => !skill.off).length}`, skills.map(skill => {
  const act = (title: string, name: string, icon: string, hint: string) => button(title, () => post("skill", { name: skill.name, act: name }), { icon, small: true, title: hint });
  return row(skill.name, [note(skill.when), note(skill.plugin ? "插件带的，跟着插件走" : skill.from ? `从 ${skill.from} 装的${skill.commit ? `，版本 ${skill.commit}` : ""}${skill.at ? `，${dayText(skill.at)}` : ""}` : "你教的"),
    tag("details", "lab-did", {}, tag("summary", "", {}, "看步骤"), tag("div", "lab-habits", {}, prose(skill.steps))),
    tag("details", "lab-did", {}, tag("summary", "", {}, `看文件 ${skill.files.length}`), tag("div", "lab-files", {}, ...skill.files.map(file => fileOf(skill.name, file)))),
    skill.plugin ? null : tag("div", "lab-actions", {}, skill.off ? act("启用", "on", "play", "它又看得到这个技能") : act("停用", "off", "pause", "留着，但它看不到"), skill.from ? act("更新", "update", "fast-forward", "照原来的地址再拿一次，旧的留底") : null,
      button("删", () => post("skill", { name: skill.name }), { icon: "x", small: true }))], [], skill.off);
}), "还没有。把技能的 GitHub 地址发给它，它就自己装好；或者教它一遍做法，它会存下来")];

const LEVEL: Record<string, string> = { "": "没定级", look: "只看", change: "会改东西", send: "会发出去", irreversible: "撤不回" };
function mcpTab(servers: NonNullable<State["mcp"]>): Kid[] {
  const word: Record<string, string> = { ok: "连着", off: "停用了", needs_key: "差密钥", needs_login: "要登录", error: "没连上", connecting: "正在连" };
  const tone: Record<string, string> = { ok: "ok", error: "error", connecting: "running" };
  return servers.length ? servers.map(one => {
    const act = (body: object) => post("mcp", { name: one.name, ...body });
    const fields = one.needs.map(key => { const box = tag("input", "ds-input", { type: "password", autocomplete: "off", "aria-label": key }); box.onfocus = () => { editing = `mcp:${one.name}`; }; return { key, box }; });
    const level = (tool: typeof one.tools[number]) => {
      const pick = tag("select", "", { "aria-label": `${tool.name} 算哪一级` }, ...Object.entries(LEVEL).filter(([key]) => key || !tool.level).map(([key, text]) => tag("option", "", { value: key, ...((tool.level ?? "") === key ? { selected: "" } : {}) }, text)));
      pick.onchange = () => void act({ act: "level", tool: tool.name, level: pick.value });
      return tag("span", "ds-chip-select", {}, LEVEL[tool.level ?? ""], pick);
    };
    return tag("section", "lab-section", {},
      tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, one.name), one.about ? note(one.about) : null, note(one.how)), tag("span", "ds-status-pill", { "data-tone": tone[one.state] ?? "idle" }, word[one.state])),
      one.state === "error" ? tag("p", "lab-problem", {}, one.problem) : null,
      ...(fields.length ? [tag("div", "lab-field", {}, ...fields.flatMap(({ key, box }) => [tag("span", "ds-mono-label", {}, key), box]), note("存在这台电脑上，不给模型看。"),
        tag("div", "lab-actions", {}, button("填好了", async () => { if (await act({ act: "keys", keys: Object.fromEntries(fields.map(({ key, box }) => [key, box.value])) })) { editing = ""; render(); } }, { icon: "check", small: true })))] : []),
      one.login ? tag("div", "lab-field", {}, note("要你登录授权。在玄武这台电脑的浏览器里打开。"), tag("a", "ds-btn ds-btn--sm lab-link", { href: one.login, target: "_blank", rel: "noopener noreferrer" }, "登录")) : null,
      one.tools.length ? tag("details", "lab-did", {}, tag("summary", "", {}, `${one.tools.length} 个工具${one.tools.some(tool => !tool.level) ? `，${one.tools.filter(tool => !tool.level).length} 个没定级` : ""}`),
        tag("div", "lab-habits", {}, ...one.tools.map(tool => row(tool.name, [note(tool.description.length > 200 ? `${tool.description.slice(0, 200)}……` : tool.description)], [level(tool)])))) : null,
      tag("div", "lab-actions", {}, one.state === "off" ? button("启用", () => act({ act: "on" }), { icon: "play", small: true }) : button("停用", () => act({ act: "off" }), { icon: "pause", small: true }),
        one.state === "off" ? null : button("重连", () => act({ act: "again" }), { icon: "fast-forward", small: true, title: "断开再连，重新看有哪些工具" }), button("删", () => act({ act: "remove" }), { icon: "x", small: true, title: "配置和密钥一起删" })));
  }) : [section("接着的 MCP 服务", [], "还没有。把 MCP 的网址、GitHub 地址或者一段配置发给它，它自己接上；要密钥的话，会在这里出一个空格等你填")];
}

const ROUTE: Record<string, string> = { sorting: "在分", wake: "叫醒了它", report: "等着进汇报", reported: "汇报过了", keep: "只存着" };
function lettersTab(letters: NonNullable<State["letters"]>): Kid[] {
  const line = (item: typeof letters.list[number]) => row(`${item.name}：${item.text}`, [note(`${dayText(item.at)} ${clockText(item.at)}，${item.from}；${ROUTE[item.to]}${item.why ? `，${item.why}` : ""}`)],
    item.to === "wake" || item.to === "sorting" ? [] : [button("叫它看", () => post("wake", { id: item.id }), { small: true, title: "这封还是交给它办" })], item.to === "keep");
  return [
    section("什么该叫我", [editing === "care" ? editor("care", "改什么该叫我", letters.care, 8, text => post("care", { text }))
      : tag("div", "lab-habits", {}, letters.care ? prose(letters.care) : note("还没写。例如：客户 A 的任何变化都告诉我；项目丙我不管了。也可以直接跟它说"), edit("care"))], ""),
    section("别人的来信", letters.list.map(line), "还没有。别人说的话先分一遍：该办的叫醒它，不急的攒进早晚 8 点的汇报，别的只存着"),
  ];
}

const FILE_WORD: Record<string, string> = { read: "读了", list: "看了目录", find: "在里面找", take: "拿了一份", code: "派代码活到", write: "写到", edit: "改", move: "挪走", delete: "删", written: "写好了", denied: "拦下了" };
function filesTab(files: NonNullable<State["files"]>): Kid[] {
  const save = (change: { block?: string[]; allow?: string[] }) => post("files", { block: files.block, allow: files.allow, ...change });
  const rules = (key: "block" | "allow", title: string, empty: string) => section(title, [
    ...files[key].map(path => row(path, [], [button("删", () => save({ [key]: files[key].filter(item => item !== path) }), { icon: "x", small: true })])),
    editing === key ? editor(key, title, "", 1, text => save({ [key]: [...files[key], text.trim()] })) : button("加一个", async () => { editing = key; render(); }, { small: true }),
  ], empty);
  const denied = files.seen.filter(item => item.status === "denied");
  const line = (item: typeof files.seen[number]) => row(item.path, [note(`${FILE_WORD[item.status] ?? item.status}，${dayText(item.at)} ${clockText(item.at, true)}${item.by ? `，起因：${item.by === "主人" ? "你说的话" : item.by}` : ""}${item.why ? `，${item.why}` : ""}`)]);
  return [
    ...(denied.length ? [section(`拦下的 ${denied.length}`, denied.slice(0, 20).map(line), "")] : []),
    rules("block", "不让看的地方", ""),
    rules("allow", "单独放行的", ""),
    tag("section", "lab-section", {}, note("主目录里别的都能看。点开头的设置、.env、私钥、.git 这类放密钥的地方一直不让看，要看就单独放行。路径用 ~ 或 / 开头。")),
    section("最近看过和动过的", files.seen.filter(item => item.status !== "denied").slice(0, 100).map(line), "还没有"),
    tag("section", "lab-section", {}, tag("a", "ds-btn ds-btn--sm lab-link", { href: "/api/trace", download: "xuanwu-trace.jsonl" }, "导出全部记录"), note("用过的每个工具、碰过的文件、网址、命令都在里面，只能加不能改。")),
  ];
}

/** 能插能拔的。拔掉只是不用了，它记的东西都留着。 */
function pluginsTab(s: State): Kid[] {
  return [section("插件", s.plugins.map(one => {
    const flip = (on: boolean, self?: string) => async () => { if (await post("plug", { id: one.id, on, ...(self ? { self } : {}) })) { editing = ""; render(); } };
    if (editing === `plug:${one.id}`) {
      const box = tag("input", "ds-input", { maxlength: "200", "aria-label": one.asks ?? "" });
      return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, one.asks ?? ""), box, tag("div", "lab-actions", {},
        button("接上", async () => flip(true, box.value.trim())(), { icon: "check", small: true }), button("取消", async () => { editing = ""; render(); }, { icon: "x", small: true })));
    }
    return row(one.name, [note(one.on && one.state ? one.state : one.about)], [one.on ? button("拔掉", flip(false), { icon: "x", small: true, title: "它记的东西留着，接回来还在" }) : button("接上", one.asks ? async () => { editing = `plug:${one.id}`; render(); } : flip(true), { icon: "play", small: true })], !one.on);
  }), "")];
}

function devicesTab(s: State): Kid[] {
  const start = (kind: State["devices"][number]["kind"], name: string) => async () => {
    const answer = await ask("pair", { name, kind });
    if (!answer) return;
    editing = "";
    pairing = { name, kind, uri: String(answer.uri) };
    render();
  };
  const naming = (kind: State["devices"][number]["kind"], title: string, value: string) => {
    if (editing !== kind) return button(title, async () => { editing = kind; render(); }, { small: true });
    const box = tag("input", "ds-input", { maxlength: "20", "aria-label": "给它起个名字" });
    box.value = value;
    return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, kind === "node" ? "给它起个名字，派活时用它说是哪台" : "给它起个名字，对话里会写明是从哪台说的"), box, tag("div", "lab-actions", {},
      button("出码", async () => start(kind, box.value.trim())(), { icon: "check", small: true }), button("取消", async () => { editing = ""; render(); }, { icon: "x", small: true })));
  };
  const free = (name: string, gap = " ") => { for (let i = 1; ; i++) { const one = i > 1 ? `${name}${gap}${i}` : name; if (!s.devices.some(device => device.name === one)) return one; } };
  const code = () => {
    if (!pairing) return null;
    const { kind, name, uri } = pairing;
    const given = `XUANWU_PAIR='${uri}'`;
    const lines: Array<[string, string]> = kind === "pet" ? [["Mac，在玄武代码目录里", `${given} desktop/pet/build-mac.sh --install`], ["Linux", `${given} xuanwu-pet`]]
      : [["", kind === "node" ? `${given} scripts/core-service.sh install node` : uri]];
    return section(kind === "node" ? `在那台电脑的玄武代码目录里运行，配好“${name}”，以后开机自己连` : kind === "pet" ? `在那台电脑上运行，配好“${name}”` : `用玄武 App 扫，配好“${name}”`, [
      ...(kind === "phone" ? [tag("div", "lab-qr", { role: "img", "aria-label": "配对二维码" }, qrCode(uri))] : []),
      ...lines.flatMap(([where, text]) => [...(where ? [note(where)] : []), tag("code", "lab-code", {}, text), tag("div", "lab-actions", {}, button("复制", () => navigator.clipboard.writeText(text), { small: true }))]),
      tag("div", "lab-actions", {}, button("收起", async () => { pairing = undefined; render(); }, { icon: "x", small: true })),
      note(kind === "node" ? "只显示这一次，十分钟没人用就作废。连上以后玄武就能在那台看文件、派代码活，规矩跟这台一样；那台不能替你说话。" : "只显示这一次，十分钟没人用就作废。谁拿到它谁就能替你说话，别发给别人。"),
    ], "");
  };
  return [
    code(),
    ...(s.bare ? [section("凭据没藏住", [note("这台电脑没有能用的隔离工具，玄武跑的命令读得到它自己的凭据。Linux 上装好 bwrap 再重启它")], "")] : []),
    ...(s.real ? [section("认过的浏览器", s.browsers.map(one => row(one.name, [note(`${dayText(one.at)} ${clockText(one.at)} 认的`)], [button("撤掉", () => post("forget", { id: one.id }), { icon: "x", small: true, title: "它马上看不到也动不了" })])), "")] : []),
    section("你的设备", s.devices.map(device => row(device.name, [note(`${device.kind === "node" ? "干活的电脑，" : ""}${device.waiting ? "码还没人用" : device.online ? "开着" : "没连着"}${device.waiting || device.usedAt === null ? "" : `，${dayText(device.usedAt)} ${clockText(device.usedAt)} 用过`}${device.push ? "；锁屏时会提醒" : ""}`)],
      [button("撤掉", async () => { if (await post("unpair", { id: device.id }) && pairing?.name === device.name) { pairing = undefined; render(); } }, { icon: "x", small: true, title: "它的凭据马上作废" })], device.waiting)), "还没有。手机和桌宠配上以后，说的是同一段对话；别的电脑配上以后，玄武能在那台干活"),
    section("配一台", [naming("phone", "配手机", free("手机")), naming("pet", "配桌宠", free("桌宠")), naming("node", "配电脑", free("电脑", "-"))], ""),
    tag("section", "lab-section", {}, note("它们要跟这台电脑在同一个局域网里。传输没有加密，别在外面的公共网络上用。一台都没配的时候，这台电脑不对局域网开口。")),
  ];
}

function grantTab(s: State): Kid[] {
  const change = (ref: string, text: string, to: string, name: string) => button(text, () => post("grant", { ref, state: to }), { icon: name, small: true, danger: to === "off" });
  return [
    section("长期授权", s.grants.filter(g => !g.ban && g.state !== "card").map(g => row(g.text, [], [g.state === "on" ? change(g.ref, "暂停", "paused", "pause") : change(g.ref, "恢复", "on", "play"), change(g.ref, "关掉", "off", "x")])), "没有。跟它说“以后这种直接做”，它会起草一张，你点了才生效"),
    section("禁止的", s.grants.filter(g => g.ban).map(g => row(g.text, [], [change(g.ref, "解除", "off", "x")])), "没有"),
  ];
}

const journalTab = (s: State): Kid[] => [section(`流水，只增不改 · 今天 ${Math.round(s.tokensToday / 1000)}K TOKEN · ${s.model}`,
  s.journal.map(line => tag("div", "lab-journal", { "data-tone": line.tone }, tag("time", "ds-mono-label", {}, clockText(line.at, true)), tag("span", "", {}, line.text))), "还没有")];

/** 替外面的世界说话：别人发消息、日历变了、活做完了。 */
function worldForms(): { root: HTMLElement; jobs(list: State["jobs"]): void } {
  const field = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);
  const text = (placeholder: string, value = "") => { const box = tag("input", "ds-input", { placeholder }); box.value = value; return box; };
  const form = (title: string, fields: HTMLElement[], go: string, body: () => unknown, clear: HTMLInputElement | HTMLTextAreaElement) => {
    const one = tag("form", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...fields, tag("button", "ds-btn ds-btn--sm", { type: "submit" }, go));
    one.onsubmit = async event => { event.preventDefault(); if (await post("world", body())) clear.value = ""; };
    return one;
  };
  const name = text("谁", "张三");
  const words = tag("textarea", "ds-textarea", { rows: "3", placeholder: "例如：1.2.3 上生产吧" });
  const from = tag("input", "ds-input", { type: "datetime-local" });
  const to = tag("input", "ds-input", { type: "datetime-local" });
  const title = text("例如：临时出差");
  const which = tag("select", "ds-input");
  const good = tag("select", "ds-input", {}, tag("option", "", { value: "1" }, "做完了"), tag("option", "", { value: "" }, "没做成"));
  const result = tag("textarea", "ds-textarea", { rows: "3", placeholder: "这个活带回来的结果" });
  let known = "";
  return {
    root: tag("div", "", {},
      form("有人发来消息", [field("谁", name), field("说什么", words)], "发给玄武", () => ({ kind: "message", name: name.value, text: words.value }), words),
      form("活有结果了", [field("哪个活", which), field("怎样", good), field("结果", result)], "交回去", () => ({ kind: "job", ref: which.value, ok: !!good.value, text: result.value }), result),
      form("日历多了一件事", [field("从", from), field("到", to), field("什么事", title)], "加上", () => ({ kind: "calendar", from: from.value, to: to.value, text: title.value }), title)),
    jobs(list) {
      const next = JSON.stringify(list.map(job => [job.ref, job.task]));
      if (next === known) return;
      known = next;
      which.replaceChildren(...(list.length ? list.map(job => tag("option", "", { value: job.ref }, `${job.ref} ${job.task}`)) : [tag("option", "", { value: "" }, "现在没有在跑的活")]));
    },
  };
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
  const { form, box } = codeForm("这个浏览器还没认过", "在玄武这台电脑上打开你自己的终端，运行下面这行，把出来的码填进来。认一次就记住了。", command, "进入", async code => {
    const answer = await fetch("/api/enter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => undefined);
    if (answer?.ok) { location.reload(); return ""; }
    return (await answer?.json().catch(() => undefined) as { error?: string } | undefined)?.error ?? "连不上玄武，看看它还在不在跑";
  });
  const app = document.getElementById("app")!;
  app.className = "lab-gate-page bg-grid-tech";
  app.replaceChildren(form);
  box.focus();
}

let source: EventSource | undefined;
/** 先问一声认不认得，认得才连上。 */
async function begin(): Promise<void> {
  const answer = await fetch("/api/state").catch(() => undefined);
  if (answer?.status === 401) { source?.close(); return gate((await answer.json() as { command: string }).command); }
  if (source && source.readyState !== EventSource.CLOSED) return;
  source = new EventSource("/api/events");
  source.onmessage = event => { linked = true; state = JSON.parse(event.data as string) as State; render(); };
  // 玄武重启过的话，摆出来的要重新报一遍。它不自己重连时，再问一声是不是被撤掉了。
  source.onerror = () => { linked = false; reported.clear(); render(); setTimeout(() => void begin(), 1500); };
}
void begin();
document.addEventListener("visibilitychange", render);
setInterval(tickClock, 250);
