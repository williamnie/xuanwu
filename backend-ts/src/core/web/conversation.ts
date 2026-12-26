/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { button, clockText, icon, note, prose, tag } from "./dom.ts";
import type { Hit, Line, TalkDay } from "./history.ts";
import type { State } from "./state.ts";
import { transcript } from "./talk.ts";

function label(day: string, today: string) {
  const [year, month, date] = day.split("-");
  return (today.startsWith(year) ? "" : year + " 年 ") + Number(month) + " 月 " + Number(date) + " 日";
}

async function read<T>(params: Record<string, string>): Promise<T | undefined> {
  try {
    const answer = await fetch("/api/talk?" + new URLSearchParams(params), { signal: AbortSignal.timeout(10000) });
    if (answer.ok) return await answer.json();
  } catch { /* 保留已读的，让主人能重试 */ }
}

export function conversation(report: (error: string) => void) {
  const view = transcript();
  const past = tag("div", "lab-past"), current = tag("div", "lab-lines", { "aria-live": "polite" }), tail = tag("div", "lab-lines", { "aria-live": "polite" });
  const root = tag("section", "lab-talk", { "aria-label": "对话" }, past, current, tail);
  const search = finder(jump);
  const days = new Map<string, number>(), opened = new Map<string, Line[]>();
  const today = new Map<number, Line>();
  let state: State, cursor = "", more = false, key = "", selected = 0;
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
    if (more) past.append(button("看更早的", () => dates(cursor), { small: true }));
    for (const [day, count] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      const lines = opened.get(day);
      const row = tag("button", "lab-date", { type: "button", "data-day": day, "aria-expanded": String(!!lines) },
        label(day, state.today) + "，" + count + " 句", tag("span", "lab-note", {}, lines ? "收起" : "展开"));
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
      report("没读到以前的日期，点“看更早的”再试一次");
    } else {
      for (const { day, count } of result.days) days.set(day, count);
      cursor = result.days.at(-1)?.day ?? "";
      more = result.more;
    }
    keep(paintPast, follow && !before);
  }

  async function load(day: string) {
    const result = await read<{ talk: Line[] }>({ day });
    if (!result) { report("没读到那天的对话，请再试一次"); return false; }
    report("");
    if (day === state.today) {
      for (const line of result.talk) if (!today.has(line.id)) today.set(line.id, line);
    } else {
      days.set(day, result.talk.length);
      opened.set(day, result.talk);
    }
    return true;
  }

  function paintToday() {
    const lines = [...today.values()].sort((a, b) => a.at - b.at || a.id - b.id);
    const last = lines.at(-1);
    const error = state.problem && last?.how === "system" && last.text.startsWith(state.problem) ? last : undefined;
    current.replaceChildren(tag("div", "lab-day ds-mono-label", {}, "今天 · " + label(state.today, state.today)));
    if (state.talkCount > lines.length) current.append(button("看今天更早的对话", async () => {
      if (await load(state.today)) {
        follow = false;
        keep(paintToday);
        root.scrollTop += current.getBoundingClientRect().top - root.getBoundingClientRect().top;
      }
    }, { small: true }));
    current.append(...view.draw(lines, error));
    if (!lines.length) current.append(tag("div", "lab-empty", {}, icon("message-square", 34), tag("p", "", {},
      state.real ? "跟它说件事，它会记着、去查、到点来找你" : "说一件要跟几天的事，再把钟拨快，看它自己回来")));
    tail.replaceChildren();
    if (state.thinking?.from === "owner") tail.append(tag("div", "lab-thinking", {}, tag("span", "ds-spinner"),
      note(state.thinking.tools ? `正在想，已用 ${state.thinking.tools} 个工具` : "正在想")));
    if (state.problem && !error) tail.append(tag("article", "ds-bubble ds-bubble--error lab-line", {}, prose(state.problem)));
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
    if (!target) return report("没找到这句话，请重新搜一次");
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
    const next = JSON.stringify([s.today, s.talkCount, s.talk, s.thinking, s.problem]);
    if (key === next) return;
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

  let width = 0;
  new ResizeObserver(() => {
    if (!root.clientWidth || width === root.clientWidth) return;
    width = root.clientWidth;
    keep(() => view.measure(root), follow);
  }).observe(root);
  return { root, search: search.root, show, bottom, resized() { if (follow) bottom(); } };
}

function finder(jump: (hit: Hit) => Promise<void>) {
  const input = tag("input", "ds-input", { type: "search", placeholder: "搜对话", "aria-label": "搜对话" });
  const results = tag("div", "lab-results", { "aria-live": "polite" });
  const dismiss = tag("button", "ds-btn ds-btn--sm", { type: "button", hidden: "" }, "关闭");
  const root = tag("form", "lab-find", { role: "search" },
    tag("div", "lab-query", {}, input, tag("button", "ds-btn ds-btn--sm", { type: "submit" }, "搜索"), dismiss), results);
  let request = 0;
  function close() { request++; results.replaceChildren(); dismiss.hidden = true; }
  async function find(before = "") {
    const q = input.value.trim();
    if (!q) return close();
    const mine = ++request;
    dismiss.hidden = false;
    if (!before) results.replaceChildren(note("正在找…"));
    const page = await read<{ hits: Hit[]; more: boolean }>({ q, before });
    if (request !== mine) return;
    if (!page) return results.replaceChildren(note("没搜成，请再试一次"));
    if (!before) results.replaceChildren();
    if (!page.hits.length) return results.append(note("没有找到这句话"));
    for (const hit of page.hits) {
      const row = tag("button", "lab-preview", { type: "button" }, hit.day + " " + clockText(hit.at) + " · " + hit.text);
      row.onclick = () => jump(hit);
      results.append(row);
    }
    if (page.more) {
      const more = button("看更多结果", async () => { more.remove(); await find(String(page.hits.at(-1)!.id)); }, { small: true });
      results.append(more);
    }
  }
  dismiss.onclick = input.oninput = close;
  root.onsubmit = event => { event.preventDefault(); void find(); };
  return { root, close };
}
