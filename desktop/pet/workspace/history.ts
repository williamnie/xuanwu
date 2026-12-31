import { localize, locale } from "../../../backend-ts/src/core/web/i18n.ts";
import { ui } from "./ui.ts";
import { tag, note, paint, prose, icon, clockText, type State } from "../../../backend-ts/src/core/web/dom.ts";
import { transcript } from "../../../backend-ts/src/core/web/talk.ts";
import { chatStatusLine, heldInputBar } from "../../../backend-ts/src/core/web/contextStatus.ts";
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

const contextSize = 8;

export function timeline(go: Go, retryHeld?: () => Promise<unknown>, discardHeld?: () => Promise<unknown>) {
  const entries = tag("div", "day-list");
  const days = tag("details", "chat-history", {}, tag("summary", "group", {}, icon("chevron-right", 13), "聊天记录"), entries);
  const previous = tag("div", "lab-lines");
  const log = tag("div", "lab-lines", { "aria-live": "polite" });
  const tail = tag("div", "lab-lines");
  const root = tag("section", "lab-talk", { "aria-label": "玄武对话" }, previous, log, tail);
  const view = transcript();
  let today = "",
    selected = "",
    contextDay = "",
    past: TalkDay[] = [],
    more = false,
    failed = false,
    loading = false;
  let records: Line[] = [],
    loadID = 0,
    active = "",
    key = "",
    tailKey = "",
    focusID = 0,
    follow = true,
    latest: State,
    lastProblem: string | false = false;
  localize(() => {
    days.querySelector("summary")!.lastChild!.textContent = ui("聊天记录", "Chat history");
    root.ariaLabel = ui("玄武对话", "Xuanwu chat");
    contextDay = "";
    tailKey = "";
    previous.replaceChildren();
    paintTail();
  });
  const bottom = () => {
    follow = true;
    root.scrollTop = root.scrollHeight;
  };
  root.onscroll = () => {
    follow = root.scrollHeight - root.scrollTop - root.clientHeight < 4;
  };
  function nav() {
    days.hidden = !past.length && !failed && !loading;
    paint(entries, [past, today, selected, more, failed, loading], () => [
      ...past.map(({ day, count }) => {
        const b = row(dayLabel(day, today), () => go("chat/" + day), note(count + ui(" 条", count === 1 ? " message" : " messages")));
        b.dataset.day = day;
        if (selected === day) b.setAttribute("aria-current", "page");
        return b;
      }),
      loading ? note(ui("正在读取…", "Loading…")) : failed || more ? action(failed ? ui("重新读取", "Retry") : ui("更早的对话", "Earlier chats"), dates) : null,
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
      past = dayRows(date, [...past, ...result.days]);
      void continueChat();
      more = result.more;
    } else failed = true;
    nav();
  }
  // 跨天后仍能接着上次聊。只在当天消息较少时补一次最近的上下文。
  async function continueChat() {
    const day = past[0]?.day;
    if (!day || contextDay || active !== today || latest.talkCount >= contextSize) return;
    contextDay = day;
    const result = await read<{ talk: Line[] }>({ day });
    if (contextDay !== day || !result?.talk.length) return;
    const height = root.scrollHeight;
    previous.replaceChildren(
      tag(
        "div",
        "day-title",
        {},
        action(dayLabel(day, today) + ui(" · 查看完整记录", " · View full chat"), () => go("chat/" + day)),
      ),
      ...view.draw(result.talk.slice(-contextSize)),
    );
    if (active !== today) return;
    view.measure(previous);
    if (!records.length) log.replaceChildren();
    if (follow) bottom();
    else root.scrollTop += root.scrollHeight - height;
  }
  function index(s: State, day: string | null) {
    if (day && day !== selected) days.open = true;
    selected = day || "";
    if (today !== s.today) {
      today = s.today;
      past = [];
      contextDay = "";
      previous.replaceChildren();
      loading = more = false;
      void dates();
    }
    nav();
  }
  function paintTail() {
    if (!latest) return;
    const old = active !== latest.today;
    const statusLine = old ? "" : chatStatusLine(latest, Date.now() + (latest.skew ?? 0));
    const heldCount = old ? 0 : latest.heldInputCount ?? 0;
    const nextTail = JSON.stringify([statusLine, heldCount, !!retryHeld, !!discardHeld, lastProblem || ""]);
    if (tailKey === nextTail) return;
    tailKey = nextTail;
    tail.replaceChildren();
    if (statusLine) tail.append(tag("div", "lab-thinking", {}, tag("span", "ds-spinner"), note(statusLine)));
    const held = heldInputBar(heldCount, retryHeld, discardHeld);
    if (held) tail.append(held);
    if (lastProblem) tail.append(tag("article", "lab-system", {}, prose(lastProblem)));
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
    lastProblem = problem && !error ? problem : false;
    if (focusID) view.reveal(focusID);
    const header = tag(
      "div",
      "day-title",
      {},
      dayLabel(active, latest.today),
      old ? action(ui("回到最新", "Back to latest"), () => go("chat"), "arrow-right") : null,
    );
    log.replaceChildren(header, ...view.draw(records, error));
    if (!records.length) {
      if (!old && previous.childElementCount) log.replaceChildren();
      else log.append(tag("div", "lab-empty", {}, old ? ui("当天没有可见记录", "No messages for this day") : ui("有什么事要交给玄武？", "What can Xuanwu help with?")));
    }
    paintTail();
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
      const retry = action(ui("读取完整记录失败，点此重试", "Could not load the full chat. Retry"), () => {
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
    const signature = JSON.stringify([locale(), next, s.today, hit, ...(old ? [] : [s.talk, s.talkCount, s.thinking, s.problem, s.contextStatus, s.heldInputCount])]);
    if (key === signature) return paintTail();
    key = signature;
    if (changed) {
      loadID++;
      active = next;
      previous.hidden = old;
      records = [];
      follow = !old;
      log.replaceChildren();
      tailKey = "";
      tail.replaceChildren();
    }
    if (hit) focusID = hit;
    else if (changed) focusID = 0;
    if (old) {
      if (changed) {
        log.append(note(ui("正在读取…", "Loading…")));
        void full(next);
      } else if (hit || records.length) draw(false);
      return;
    }
    if (changed && previous.childElementCount) view.measure(previous);
    void continueChat();
    records = mergeLines(records, s.talk);
    draw(follow);
    if (records.length < s.talkCount) void full(next);
  }
  new ResizeObserver(() => {
    if (root.clientWidth) {
      view.measure(log);
      view.measure(previous);
      if (follow) bottom();
    }
  }).observe(root);
  return { root, days, index, show, tick: paintTail, bottom };
}

export function searchHistory(modal: HTMLDialogElement, results: HTMLElement, q: string, jump: (h: Hit) => void) {
  const box = tag("div", "history-hits");
  results.append(box);
  async function run(before = "") {
    if (!box.isConnected || !modal.open) return;
    const loading = note(ui("搜索对话中…", "Searching chat…"));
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
    if (!response) return next(ui("重试", "Retry"), before);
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
    if (!response.hits.length && !before) box.append(note(ui("没有匹配的对话", "No matching messages")));
    if (response.more && response.hits.length) next(ui("更多结果", "More results"), String(response.hits.at(-1)!.id));
  }
  setTimeout(() => void run(), 180);
}
