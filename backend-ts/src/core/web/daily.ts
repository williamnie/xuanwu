/// <reference lib="dom" />
import type { DailyPage, DailyView } from "../packages/daily/daily.ts";
import { button, note, tag } from "./dom.ts";

export function dailyPanel(detail: (day: string) => Promise<DailyPage | undefined>) {
  const root = tag("section", "lab-talk", { "aria-label": "日报" });
  let picked = "", drawn = "", load = 0;
  function show(view: DailyView) {
    const { days, revision } = view;
    if (!days.includes(picked)) picked = days[0] ?? "";
    const key = picked + "/" + revision;
    if (drawn === key) return;
    drawn = key;
    const ticket = ++load;
    if (!picked) {
      root.replaceChildren(note("还没有日报。每晚 23 点整理当天的事，没做事的日子会跳过。"));
      return;
    }
    const index = days.indexOf(picked);
    function pick(day: string) { picked = day; show(view); }
    const box = tag("select", "", { "aria-label": "选择日报日期" },
      ...days.map(day => tag("option", "", { value: day }, day)));
    box.value = picked;
    box.onchange = () => pick(box.value);
    const bar = tag("div", "lab-board-bar", {},
      button("前一天", async () => pick(days[index + 1]), { off: index === days.length - 1 }),
      tag("span", "ds-chip-select", {}, picked, box),
      button("后一天", async () => pick(days[index - 1]), { off: index === 0 }));
    const body = tag("div", "lab-prose", { "aria-live": "polite" }, note("正在读取日报…"));
    root.replaceChildren(bar, body);
    root.scrollTop = 0;
    void detail(picked).then(page => {
      if (ticket !== load) return;
      if (!page?.groups) {
        body.replaceChildren(note("没读到这天的日报。"), button("再试一次", async () => { drawn = ""; show(view); }));
        return;
      }
      body.replaceChildren(...page.groups.map(({ project, lines }) => tag("section", "lab-section", {},
        tag("strong", "", {}, project), tag("ul", "", {}, ...lines.map(line => tag("li", "", {}, line))))));
    });
  }
  return { root, side: tag("div"), open: () => false, show: (view: unknown) => show(view as DailyView) };
}
