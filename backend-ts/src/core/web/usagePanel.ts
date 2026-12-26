/// <reference lib="dom" />
import { t, zh, calendarDate, numberText as number, usd } from "./i18n.ts";
import { button, note, section, tag, type Kid } from "./dom.ts";
import type { Totals, UsageReport } from "./usage.ts";

const rate = (one: Totals) => one.cacheRate === null ? "—" : number(one.cacheRate, {
  style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1,
});
function money(one: Totals) {
  if (one.usd === null) return one.unpriced ? t("noPrice") : "—";
  return (one.estimated ? t("approx") : "") + usd(one.usd);
}
function caveats(one: Totals) {
  return [one.estimated && t("estimated", number(one.estimated)), one.unpriced && t("unpriced", number(one.unpriced)),
    one.unsplit && t("unsplit", number(one.unsplit))].filter(Boolean).join(t("period"));
}

function summary(total: Totals) {
  const fact = (title: string, value: string) => tag("div", "ds-fact", {}, tag("small", "", {}, title), tag("strong", "", {}, value));
  return tag("div", "ds-facts", {}, fact(t("spend"), money(total)), fact(t("tokens"), number(total.tokens)), fact(t("cacheRate"), rate(total)));
}

function chart(days: UsageReport["days"]) {
  const parts = [["main", t("main")], ["code", t("coding")], ["other", t("other")]] as const;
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
    const label = t("usageLabel", calendarDate(day.day), money(day), number(day.tokens), rate(day));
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
  return section(priced ? t("dailyCost") : t("dailyTokens"), [
    bars, tag("div", "usage-dates ds-mono-label", {}, ...dates.map(d => tag("span", "", {}, calendarDate(d.day, false)))), detail,
  ], "");
}

function breakdown(title: string, list: UsageReport["sources"]) {
  const line = (name: Kid, tokens: string, cost: string) => tag("div", "usage-line", {},
    tag("div", "", {}, name), tag("span", "", {}, tokens), tag("span", "", {}, cost));
  const rows = list.map(one => line(tag("div", "", {}, one.name, one.unpriced > 0 && one.usd !== null && note(t("missingPrices", one.unpriced))),
    number(one.tokens), money(one)));
  if (rows.length) {
    const head = line(title, t("tokensColumn"), t("cost"));
    head.classList.add("ds-mono-label");
    return tag("section", "lab-section", {}, head, ...rows);
  }
  return section(title, [], t("noPricedIssues"));
}

function sourceName(value: string) {
  const key = (["main", "helper", "coding", "sortSource", "titleSource", "legacySource"] as const).find(key => zh[key] === value);
  return key ? t(key) : value;
}

function content(data: UsageReport) {
  const { total, days, sources, models, projects, issues } = data;
  const notes = tag("div", "lab-section", {}, note(t("pricingHint")),
    caveats(total) && note(caveats(total) + t("period")));
  if (!sources.length) return [summary(total), notes, tag("section", "lab-section", {}, note(t("noUsage")))];
  return [summary(total), notes, chart(days), breakdown(t("bySource"), sources.map(one => ({ ...one, name: sourceName(one.name) }))), breakdown(t("byModel"), models), breakdown(t("byProject"), projects),
    breakdown(t("topIssues"), issues.map(one => ({ ...one, name: [`Issue #${one.id}`, one.title].filter(Boolean).join(" · ") })))];
}

export function usagePanel() {
  const tabs = tag("div", "ds-tabs", { "aria-label": t("usagePeriod") }), body = tag("div");
  const root = tag("div", "lab-usage", {}, tabs, body);
  let today = "", days = 7, request = 0;
  async function load() {
    const id = ++request;
    for (const tab of periods) {
      if (tab.value === String(days)) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    body.replaceChildren(tag("div", "lab-section", {}, note(t("loadingUsage"))));
    try {
      const answer = await fetch("/api/usage?days=" + days, { signal: AbortSignal.timeout(10000) });
      if (!answer.ok) throw new Error();
      const data = await answer.json() as UsageReport;
      if (id === request) body.replaceChildren(...content(data));
    } catch {
      if (id === request) body.replaceChildren(tag("div", "lab-section", {}, note(t("usageFailed")), button(t("retry"), load)));
    }
  }
  const periods = [1, 7, 30].map(n => {
    const tab = tag("button", "", { type: "button", value: String(n) }, n === 1 ? t("today") : n + t("daysSuffix"));
    tab.onclick = () => { days = n; void load(); };
    return tab;
  });
  tabs.append(...periods, button(t("refresh"), load));
  return {
    root,
    show(day: string) { if (day !== today) { today = day; void load(); } },
    close() { today = ""; request++; body.replaceChildren(); },
  };
}
