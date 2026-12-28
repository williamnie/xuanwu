import { tag, note, paint, prose, clockText, type State } from "../../../backend-ts/src/core/web/dom.ts";
import { transcript } from "../../../backend-ts/src/core/web/talk.ts";
import { stepWords } from "../../../backend-ts/src/core/web/steps.ts";
import type { Hit, Line, TalkDay } from "../../../backend-ts/src/core/web/history.ts";
import { action, row, type Go } from "./views.ts";
import { dayRows, dayLabel, mergeLines } from "./days.ts";

async function read<T>(params: Record<string, string>): Promise<T | undefined> {
  try {
    const r = await fetch("/api/talk?" + new URLSearchParams(params), { signal: AbortSignal.timeout(15000) });
    if (r.ok) return await r.json();
  } catch {
    /* 保留已加载的记录，显示重试入口。 */
  }
}

export function timeline(go: Go) {
  const days = tag("div", "day-list");
  const log = tag("div", "lab-lines", { "aria-live": "polite" });
  const tail = tag("div", "lab-lines");
  const root = tag("section", "lab-talk", { "aria-label": "玄武对话" }, log, tail);
  const view = transcript();
  let today = "",
    selected = "",
    count = 0,
    past: TalkDay[] = [],
    more = false,
    failed = false,
    loading = false;
  let records: Line[] = [],
    loadID = 0,
    active = "",
    key = "",
    focusID = 0,
    follow = true,
    latest: State;
  const bottom = () => {
    follow = true;
    root.scrollTop = root.scrollHeight;
  };
  root.onscroll = () => {
    follow = root.scrollHeight - root.scrollTop - root.clientHeight < 4;
  };
  function nav() {
    const entries = dayRows(today, count, past);
    paint(days, [entries, today, selected, more, failed, loading], () => [
      ...entries.map(({ day, count }) => {
        const b = row(dayLabel(day, today), () => go(day === today ? "chat" : "chat/" + day), note(count + " 条"));
        b.dataset.day = day;
        if (selected === day) b.setAttribute("aria-current", "page");
        return b;
      }),
      loading ? note("正在读取…") : failed || more ? action(failed ? "重新读取" : "更早的对话", dates) : null,
    ]);
  }
  async function dates() {
    if (loading) return;
    const date = today;
    failed = false;
    loading = true;
    nav();
    const result = await read<{ days: TalkDay[]; more: boolean }>({ before: past.at(-1)?.day || date });
    if (date !== today) return;
    loading = false;
    if (result) {
      past = dayRows(date, 0, [...past, ...result.days]);
      more = result.more;
    } else failed = true;
    nav();
  }
  function index(s: State, day: string | null) {
    count = s.talkCount;
    selected = day === null ? "" : day || s.today;
    if (today !== s.today) {
      today = s.today;
      past = [];
      loading = more = false;
      void dates();
    }
    nav();
  }
  function draw(stick: boolean) {
    const top = root.getBoundingClientRect().top;
    const anchor = stick
      ? undefined
      : [...log.querySelectorAll<HTMLElement>("[data-line]")].find((n) => n.getBoundingClientRect().bottom > top);
    const y = anchor?.getBoundingClientRect().top;
    const old = active !== latest.today;
    const last = records.at(-1);
    const problem = !old && latest.problem;
    const error = problem && last?.how === "system" && last.text.startsWith(problem) ? last : undefined;
    if (focusID) view.reveal(focusID);
    const header = tag(
      "div",
      "day-title",
      {},
      dayLabel(active, latest.today),
      old ? action("回到今天", () => go("chat"), "arrow-right") : null,
    );
    log.replaceChildren(header, ...view.draw(records, error));
    if (!records.length) log.append(tag("div", "lab-empty", {}, old ? "当天没有可见记录" : "有什么事要交给玄武？"));
    tail.replaceChildren();
    if (!old && latest.thinking?.from === "owner")
      tail.append(note(latest.thinking.doing ? stepWords(latest.thinking.doing) : "正在思考…"));
    if (problem && !error) tail.append(tag("article", "lab-system", {}, prose(problem)));
    view.measure(log);
    if (focusID) {
      const target = log.querySelector<HTMLElement>(`[data-line="${focusID}"]`);
      if (target) {
        target.classList.add("lab-found");
        target.scrollIntoView({ block: "center" });
        follow = false;
        focusID = 0;
        return;
      }
    }
    if (stick) return bottom();
    if (anchor && y !== undefined) {
      const next = log.querySelector<HTMLElement>(`[data-line="${anchor.dataset.line}"]`);
      if (next) root.scrollTop += next.getBoundingClientRect().top - y;
    }
  }
  async function full(day: string) {
    const request = ++loadID;
    const result = await read<{ talk: Line[] }>({ day });
    if (request !== loadID || active !== day) return;
    if (!result) {
      const retry = action("读取完整记录失败，点此重试", () => {
        retry.remove();
        void full(day);
      });
      log.prepend(retry);
      return;
    }
    const old = day !== latest.today;
    records = old ? result.talk : mergeLines(result.talk, records);
    draw(!old && follow);
    if (old && !log.querySelector(".lab-found")) root.scrollTop = 0;
  }
  function show(s: State, day: string, hit = 0) {
    latest = s;
    const next = day || s.today;
    const old = next !== s.today;
    const changed = next !== active;
    const signature = JSON.stringify([next, s.today, hit, ...(old ? [] : [s.talk, s.talkCount, s.thinking, s.problem])]);
    if (key === signature) return;
    key = signature;
    if (changed) {
      loadID++;
      active = next;
      records = [];
      follow = !old;
      log.replaceChildren();
      tail.replaceChildren();
    }
    if (hit) focusID = hit;
    else if (changed) focusID = 0;
    if (old) {
      if (changed) {
        log.append(note("正在读取…"));
        void full(next);
      } else if (hit) draw(false);
      return;
    }
    records = mergeLines(records, s.talk);
    draw(follow);
    if (records.length < s.talkCount) void full(next);
  }
  new ResizeObserver(() => {
    if (root.clientWidth) {
      view.measure(log);
      if (follow) bottom();
    }
  }).observe(root);
  return { root, days, index, show, bottom };
}

export function searchHistory(modal: HTMLDialogElement, results: HTMLElement, q: string, jump: (h: Hit) => void) {
  const box = tag("div", "history-hits");
  results.append(box);
  async function run(before = "") {
    if (!box.isConnected || !modal.open) return;
    const loading = note("搜索对话中…");
    box.append(loading);
    const response = await read<{ hits: Hit[]; more: boolean }>({ q, before });
    loading.remove();
    if (!box.isConnected || !modal.open) return;
    const next = (title: string, cursor: string) => {
      const button = action(title, () => {
        button.remove();
        void run(cursor);
      });
      box.append(button);
    };
    if (!response) return next("重试", before);
    for (const hit of response.hits) {
      box.append(
        row(
          hit.text,
          () => {
            modal.close();
            jump(hit);
          },
          note(hit.day + " " + clockText(hit.at)),
        ),
      );
    }
    if (!response.hits.length && !before) box.append(note("没有匹配的对话"));
    if (response.more && response.hits.length) next("更多结果", String(response.hits.at(-1)!.id));
  }
  setTimeout(() => void run(), 180);
}
