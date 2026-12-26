/// <reference lib="dom" />
import { t, calendarDate, locale } from "./i18n.ts";
import type { DailyPage, DailyView } from "../packages/daily/daily.ts";
import { button, note, tag } from "./dom.ts";

export function dailyPanel(detail: (day: string) => Promise<DailyPage | undefined>) {
  const root = tag("section", "lab-talk", { "aria-label": t("diary") });
  let picked = "", drawn = "", load = 0;
  function show(view: DailyView) {
    const { days, revision } = view;
    if (!days.includes(picked)) picked = days[0] ?? "";
    root.ariaLabel = t("diary");
    const key = locale() + picked + "/" + revision;
    if (drawn === key) return;
    drawn = key;
    const ticket = ++load;
    if (!picked) {
      root.replaceChildren(note(t("noDiary")));
      return;
    }
    const index = days.indexOf(picked);
    function pick(day: string) { picked = day; show(view); }
    const box = tag("select", "", { "aria-label": t("pickDate") },
      ...days.map(day => tag("option", "", { value: day }, calendarDate(day))));
    box.value = picked;
    box.onchange = () => pick(box.value);
    const bar = tag("div", "lab-board-bar", {},
      button(t("previousDay"), async () => pick(days[index + 1]), { off: index === days.length - 1 }),
      tag("span", "ds-chip-select", {}, calendarDate(picked), box),
      button(t("nextDay"), async () => pick(days[index - 1]), { off: index === 0 }));
    const body = tag("div", "lab-prose", { "aria-live": "polite" }, note(t("loadingReport")));
    root.replaceChildren(bar, body);
    root.scrollTop = 0;
    void detail(picked).then(page => {
      if (ticket !== load) return;
      if (!page?.groups) {
        body.replaceChildren(note(t("reportFailed")), button(t("tryAgain"), async () => { drawn = ""; show(view); }));
        return;
      }
      body.replaceChildren(...page.groups.map(({ project, lines }) => tag("section", "lab-section", {},
        tag("strong", "", {}, project), tag("ul", "", {}, ...lines.map(line => tag("li", "", {}, line))))));
    });
  }
  return { root, side: tag("div"), open: () => false, show: (view: unknown) => show(view as DailyView) };
}
