/// <reference lib="dom" />
import { button, note, section, tag, type Kid } from "./dom.ts";
import type { Totals, UsageReport } from "./usage.ts";

const number = (n: number) => n.toLocaleString("zh-CN");
const rate = (one: Totals) => one.cacheRate === null ? "—" : (one.cacheRate * 100).toFixed(1) + "%";
function money(one: Totals) {
  if (one.usd === null) return one.unpriced ? "没有价格" : "—";
  const usd = one.usd;
  const value = usd > 0 && usd < 0.0001 ? "<$0.0001" : "$" + usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2);
  return (one.estimated ? "约 " : "") + value;
}
function caveats(one: Totals) {
  return [one.estimated && `${number(one.estimated)} 笔为估算`, one.unpriced && `${number(one.unpriced)} 笔没有价格，未计入金额`,
    one.unsplit && `${number(one.unsplit)} token 只报了总数，未计入缓存率`].filter(Boolean).join("。");
}

function summary(total: Totals) {
  const fact = (title: string, value: string) => tag("div", "ds-fact", {}, tag("small", "", {}, title), tag("strong", "", {}, value));
  return tag("div", "ds-facts", {}, fact("折算花费（美元）", money(total)), fact("Token 总数", number(total.tokens)), fact("缓存率", rate(total)));
}

const parts = [["main", "主脑"], ["code", "代码活"], ["other", "其他"]] as const;
function chart(days: UsageReport["days"]) {
  const bars = tag("div", "usage-bars");
  const detail = tag("div", "usage-detail", { "aria-live": "polite" });
  const priced = days.some(day => day.usd !== null);
  const value = (one: Totals) => priced ? one.usd ?? 0 : one.tokens;
  const peak = Math.max(...days.map(value));
  let active: HTMLButtonElement | undefined;
  for (const day of days) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 10 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    let top = 100;
    for (const [key] of parts) {
      const height = peak ? 100 * value(day[key]) / peak : 0;
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("class", "usage-" + key);
      rect.setAttribute("width", "10");
      rect.setAttribute("height", String(height));
      top -= height;
      rect.setAttribute("y", String(top));
      svg.append(rect);
    }
    const label = `${day.day} · ${money(day)} · ${number(day.tokens)} token · 缓存率 ${rate(day)}`;
    const bar = tag("button", "", { type: "button", "aria-label": label, "aria-pressed": "false" }, svg);
    const select = () => {
      active?.setAttribute("aria-pressed", "false");
      active = bar;
      bar.setAttribute("aria-pressed", "true");
      detail.replaceChildren(tag("strong", "", {}, label),
        tag("div", "usage-legend", {}, ...parts.map(([key, name]) =>
          tag("span", "", {}, tag("i", "usage-" + key), name + " " + (priced ? money(day[key]) : number(day[key].tokens))))),
        ...(caveats(day) ? [note(caveats(day))] : []));
    };
    bar.onclick = bar.onfocus = select;
    bars.append(bar);
    if (day === days.at(-1)) select();
  }
  const dates = days.length === 1 ? days : [days[0], days[Math.floor(days.length / 2)], days.at(-1)!];
  return section(priced ? "每天折算花费（美元）" : "每天用量（token）", [
    bars, tag("div", "usage-dates ds-mono-label", {}, ...dates.map(d => tag("span", "", {}, d.day.slice(5).replace("-", "/")))), detail,
  ], "");
}

function breakdown(title: string, list: UsageReport["sources"]) {
  const line = (name: Kid, tokens: string, cost: string) => tag("div", "usage-line", {},
    tag("div", "", {}, name), tag("span", "", {}, tokens), tag("span", "", {}, cost));
  const rows = list.map(one => line(tag("div", "", {}, one.name, one.unpriced > 0 && one.usd !== null && note(`${one.unpriced} 笔没有价格`)),
    number(one.tokens), money(one)));
  if (rows.length) {
    const head = line(title, "Token", "折算花费");
    head.classList.add("ds-mono-label");
    return tag("section", "lab-section", {}, head, ...rows);
  }
  return section(title, [], "还没有能计价的 issue。");
}

function content(data: UsageReport) {
  const { total, days, sources, models, projects, issues } = data;
  const notes = tag("div", "lab-section", {}, note("按接口价折算，用 ChatGPT 订阅不会真扣这笔钱。缓存率 = 缓存读 ÷ 全部输入。"),
    caveats(total) && note(caveats(total) + "。"));
  if (!sources.length) return [summary(total), notes, tag("section", "lab-section", {}, note("这段时间还没有用量。"))];
  return [summary(total), notes, chart(days), breakdown("按来源", sources), breakdown("按模型", models), breakdown("按项目", projects),
    breakdown("花费最高的 10 个 issue", issues.map(one => ({ ...one, name: [`Issue #${one.id}`, one.title].filter(Boolean).join(" · ") })))];
}

export function usagePanel() {
  const tabs = tag("div", "ds-tabs", { "aria-label": "用量时间范围" }), body = tag("div");
  const root = tag("div", "lab-usage", {}, tabs, body);
  let today = "", days = 7, request = 0;
  async function load() {
    const id = ++request;
    for (const tab of periods) {
      if (tab.value === String(days)) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    body.replaceChildren(tag("div", "lab-section", {}, note("正在读用量…")));
    try {
      const answer = await fetch("/api/usage?days=" + days, { signal: AbortSignal.timeout(10000) });
      if (!answer.ok) throw new Error();
      const data = await answer.json() as UsageReport;
      if (id === request) body.replaceChildren(...content(data));
    } catch {
      if (id === request) body.replaceChildren(tag("div", "lab-section", {}, note("没读到用量，请重试。"), button("重试", load)));
    }
  }
  const periods = [1, 7, 30].map(n => {
    const tab = tag("button", "", { type: "button", value: String(n) }, n === 1 ? "今天" : n + " 天");
    tab.onclick = () => { days = n; void load(); };
    return tab;
  });
  tabs.append(...periods, button("刷新", load));
  return {
    root,
    show(day: string) { if (day !== today) { today = day; void load(); } },
    close() { today = ""; request++; body.replaceChildren(); },
  };
}
