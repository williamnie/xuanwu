/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, calendarDate, localize } from "./i18n.ts";
import { button, clockText, icon, note, prose, tag } from "./dom.ts";
import type { Hit, Line, TalkDay } from "./history.ts";
import type { State } from "./state.ts";
import { chatStatusLine, heldInputBar } from "./contextStatus.ts";
import { transcript } from "./talk.ts";

function label(day: string, today: string) {
  return calendarDate(day, !today.startsWith(day.slice(0, 4)));
}

async function read<T>(params: Record<string, string>): Promise<T | undefined> {
  try {
    const answer = await fetch("/api/talk?" + new URLSearchParams(params), { signal: AbortSignal.timeout(10000) });
    if (answer.ok) return await answer.json();
  } catch { /* 保留已读的，让主人能重试 */ }
}

export function conversation(report: (error: string) => void, retryHeld?: () => Promise<unknown>, discardHeld?: () => Promise<unknown>) {
  const view = transcript();
  const past = tag("div", "lab-past"), current = tag("div", "lab-lines", { "aria-live": "polite" }), tail = tag("div", "lab-lines", { "aria-live": "polite" });
  const root = tag("section", "lab-talk", {}, past, current, tail);
  const search = finder(jump);
  const days = new Map<string, number>(), opened = new Map<string, Line[]>();
  const today = new Map<number, Line>();
  let state: State, cursor = "", more = false, key = "", tailKey = "", selected = 0;
  let lastError: Line | undefined;
  let follow = true;
  const bottom = () => { follow = true; root.scrollTop = root.scrollHeight; };
  root.onscroll = () => { follow = root.scrollHeight - root.scrollTop - root.clientHeight < 3; };

  /** 记住眼前那一句和它在屏幕上的位置。上面插入日期、今天的窗口滑动都不挪走它。 */
  function keep(draw: () => void, stick = false) {
    const top = root.getBoundingClientRect().top;
    const anchor = stick ? undefined : [...root.querySelectorAll<HTMLElement>("[data-line],[data-day]")].find(el => el.getBoundingClientRect().bottom > top);
    const y = anchor?.getBoundingClientRect().top;
    draw();
    if (stick) return bottom();
    if (!anchor || y === undefined) return;
    const next = anchor.dataset.line ? root.querySelector(`[data-line="${anchor.dataset.line}"]`) : root.querySelector(`[data-day="${anchor.dataset.day}"]`);
    if (next) root.scrollTop += next.getBoundingClientRect().top - y;
  }

  function paintPast() {
    past.replaceChildren();
    if (more) past.append(button(t("earlier"), () => dates(cursor), { small: true }));
    for (const [day, count] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      const lines = opened.get(day);
      const row = tag("button", "lab-date", { type: "button", "data-day": day, "aria-expanded": String(!!lines) },
        t("messages", label(day, state.today), count), tag("span", "lab-note", {}, lines ? t("collapse") : t("expand")));
      row.onclick = async () => {
        if (lines) opened.delete(day);
        else {
          row.disabled = true;
          const ok = await load(day);
          row.disabled = false;
          if (!ok) return;
        }
        follow = false;
        keep(paintPast);
      };
      past.append(row);
      if (lines) past.append(tag("div", "lab-lines", {}, ...view.draw(lines)));
    }
    view.measure(past);
    if (selected) past.querySelector(`[data-line="${selected}"]`)?.classList.add("lab-found");
  }

  async function dates(before: string) {
    const date = state.today;
    const result = await read<{ days: TalkDay[]; more: boolean }>({ before });
    if (date !== state.today) return;
    if (!result) {
      more = true;
      report(t("earlierFailed"));
    } else {
      for (const { day, count } of result.days) days.set(day, count);
      cursor = result.days.at(-1)?.day ?? "";
      more = result.more;
    }
    keep(paintPast, follow && !before);
  }

  async function load(day: string) {
    const result = await read<{ talk: Line[] }>({ day });
    if (!result) { report(t("dayFailed")); return false; }
    report("");
    if (day === state.today) {
      for (const line of result.talk) if (!today.has(line.id)) today.set(line.id, line);
    } else {
      days.set(day, result.talk.length);
      opened.set(day, result.talk);
    }
    return true;
  }

  function paintTail() {
    if (!state) return;
    const statusLine = chatStatusLine(state, Date.now() + (state.skew ?? 0));
    const heldCount = state.heldInputCount ?? 0;
    const problem = state.problem && !lastError ? state.problem : "";
    const nextTail = JSON.stringify([statusLine, heldCount, !!retryHeld, !!discardHeld, problem]);
    if (tailKey === nextTail) return;
    tailKey = nextTail;
    tail.replaceChildren();
    if (statusLine) tail.append(tag("div", "lab-thinking", {}, tag("span", "ds-spinner"), note(statusLine)));
    const held = heldInputBar(heldCount, retryHeld, discardHeld);
    if (held) tail.append(held);
    if (problem) tail.append(tag("article", "ds-bubble ds-bubble--error lab-line", {}, prose(problem)));
  }

  function paintToday() {
    const lines = [...today.values()].sort((a, b) => a.at - b.at || a.id - b.id);
    const last = lines.at(-1);
    const error = state.problem && last?.how === "system" && last.text.startsWith(state.problem) ? last : undefined;
    lastError = error;
    current.replaceChildren(tag("div", "lab-day ds-mono-label", {}, t("todayPrefix") + label(state.today, state.today)));
    if (state.talkCount > lines.length) current.append(button(t("earlierToday"), async () => {
      if (await load(state.today)) {
        follow = false;
        keep(paintToday);
        root.scrollTop += current.getBoundingClientRect().top - root.getBoundingClientRect().top;
      }
    }, { small: true }));
    current.append(...view.draw(lines, error));
    if (!lines.length) current.append(tag("div", "lab-empty", {}, icon("message-square", 34), tag("p", "", {},
      state.real ? t("chatHint") : t("demoChat"))));
    paintTail();
    view.measure(current);
    if (selected) current.querySelector(`[data-line="${selected}"]`)?.classList.add("lab-found");
  }

  async function jump(hit: Hit) {
    if (!(hit.day === state.today ? today.has(hit.id) : opened.has(hit.day)) && !await load(hit.day)) return;
    selected = hit.id;
    view.reveal(hit.id);
    search.close();
    paintPast();
    paintToday();
    const target = root.querySelector<HTMLElement>(`[data-line="${hit.id}"]`);
    if (!target) return report(t("missingLine"));
    follow = false;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    const gap = Math.max(0, (root.clientHeight - target.offsetHeight) / 2);
    root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top - gap;
  }

  function show(s: State) {
    const changed = state?.today !== s.today;
    const previous = state;
    state = s;
    const next = JSON.stringify([s.today, s.talkCount, s.talk, s.thinking, s.problem, s.contextStatus, s.heldInputCount]);
    if (key === next) return paintTail();
    key = next;
    keep(() => {
      if (changed) {
        // 过零点时保留主人正在看的那一天。
        if (previous && today.size) {
          days.set(previous.today, previous.talkCount);
          if (!follow) {
            opened.set(previous.today, [...today.values()].sort((a, b) => a.at - b.at || a.id - b.id));
            if (today.size < previous.talkCount) void load(previous.today).then(ok => { if (ok) keep(paintPast); });
          }
        }
        today.clear();
        cursor = "";
        paintPast();
        void dates("");
      }
      for (const line of s.talk) today.set(line.id, line);
      paintToday();
    }, follow);
  }

  localize(() => {
    root.ariaLabel = t("chat");
    if (state) { key = ""; tailKey = ""; paintPast(); paintTail(); }
  });
  let width = 0;
  new ResizeObserver(() => {
    if (!root.clientWidth || width === root.clientWidth) return;
    width = root.clientWidth;
    keep(() => view.measure(root), follow);
  }).observe(root);
  return { root, search: search.root, find: search.open, show, tick: paintTail, bottom, resized() { if (follow) bottom(); } };
}

function finder(jump: (hit: Hit) => Promise<void>) {
  const input = tag("input", "ds-input", { type: "search" });
  const results = tag("div", "lab-results", { "aria-live": "polite" });
  const dismiss = tag("button", "ds-btn ds-btn--sm", { type: "button", hidden: "" });
  let request = 0;
  const submit = tag("button", "ds-btn ds-btn--sm", { type: "submit" });
  localize(() => {
    input.placeholder = input.ariaLabel = t("searchChat");
    dismiss.textContent = t("close");
    submit.textContent = t("search");
    if (input.value) close();
  });
  const root = tag("form", "lab-find", { role: "search" },
    tag("div", "lab-query", {}, input, submit, dismiss), results);
  function close() { request++; results.replaceChildren(); dismiss.hidden = true; }
  async function find(before = "") {
    const q = input.value.trim();
    if (!q) return close();
    const mine = ++request;
    dismiss.hidden = false;
    if (!before) results.replaceChildren(note(t("searching")));
    const page = await read<{ hits: Hit[]; more: boolean }>({ q, before });
    if (request !== mine) return;
    if (!page) return results.replaceChildren(note(t("searchFailed")));
    if (!before) results.replaceChildren();
    if (!page.hits.length) return results.append(note(t("noMatches")));
    for (const hit of page.hits) {
      const row = tag("button", "lab-preview", { type: "button" }, calendarDate(hit.day) + " " + clockText(hit.at) + " · " + hit.text);
      row.onclick = () => jump(hit);
      results.append(row);
    }
    if (page.more) {
      const more = button(t("moreResults"), async () => { more.remove(); await find(String(page.hits.at(-1)!.id)); }, { small: true });
      results.append(more);
    }
  }
  dismiss.onclick = input.oninput = close;
  root.onsubmit = event => { event.preventDefault(); void find(); };
  return { root, close, open(value: string) {
    input.value = value;
    input.focus();
    if (value.trim()) void find(); else close();
  } };
}
