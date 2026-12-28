/// <reference lib="dom" />
import { t, calendarDate, locale } from "./i18n.ts";
import type { DailyPage, DailyView } from "../packages/daily/daily.ts";
import { button, icon, note, tag } from "./dom.ts";

function fold(key: string, label: string, content: HTMLElement[]) {
  return tag("details", "lab-diary-fold", { "data-part": key },
    tag("summary", "", {}, label, icon("chevron-right", 13)),
    tag("div", "lab-diary-notes", {}, ...content));
}

function article({ report, groups }: DailyPage) {
  const { title, lead, progress, issues, exceptions, pending, routine } = report;
  const points = (rows: typeof progress) => tag("dl", "", {},
    ...rows.flatMap(({ label, text }) => [tag("dt", "", {}, label), tag("dd", "", {}, text)]));
  const accepted = issues.length > 0 && fold("issues",
    t(exceptions.length ? "diaryExceptions" : "diaryAccepted", issues.length), [
      ...exceptions.map(text => tag("p", "", {}, text)),
      ...issues.map(({ ref, project, text }) => tag("div", "lab-diary-issue", {},
        tag("a", "", { href: "#issues/" + ref.slice(1) }, ref),
        tag("span", "", {}, tag("strong", "", {}, project), " · ", text))),
    ]);
  const records = groups.map(group => ({ ...group, lines: group.lines.filter(line => !/^Issue #\d+ · /.test(line)) }))
    .filter(group => group.lines.length);
  const count = records.reduce((n, group) => n + group.lines.length, 0);
  const more = count > 0 && fold("records", t("diaryRecords", count), records.map(({ project, lines }) =>
    tag("section", "", {}, tag("strong", "", {}, project),
      tag("ul", "", {}, ...lines.map(line => tag("li", "", {}, line))))));
  return [
    tag("div", "lab-diary-intro", {}, tag("h1", "", {}, title), lead && tag("p", "", {}, lead)),
    (progress.length || accepted) && tag("section", "", {},
      progress.length > 0 && tag("h2", "", {}, t("diaryProgress")),
      progress.length > 0 && points(progress), accepted),
    (pending.length > 0 || more) && tag("section", "", {},
      pending.length > 0 && tag("div", "lab-diary-pending", {}, tag("h2", "", {}, t("diaryPending")), points(pending)), more),
    routine.length > 0 && tag("footer", "", {}, tag("strong", "", {}, t("diaryRoutine")), ...routine.map(p => tag("p", "", {}, p.text))),
  ].filter((node): node is HTMLElement => !!node);
}

export function dailyPanel(detail: (day: string) => Promise<DailyPage | undefined>) {
  const root = tag("section", "lab-talk lab-diary", { "aria-label": t("diary") });
  let picked = "", drawn = "", load = 0, current = "";
  function show(view: DailyView) {
    const { days, revision } = view;
    if (!days.includes(picked)) picked = days[0] ?? "";
    root.ariaLabel = t("diary");
    const key = locale() + picked + "/" + revision;
    if (drawn === key) return;
    drawn = key;
    const ticket = ++load;
    if (!picked) {
      current = "";
      root.replaceChildren(note(t("noDiary")));
      return;
    }
    const index = days.indexOf(picked);
    function pick(day: string) { picked = day; show(view); }
    const box = tag("select", "", { "aria-label": t("pickDate") },
      ...days.map(day => tag("option", "", { value: day }, calendarDate(day))));
    box.value = picked;
    box.onchange = () => pick(box.value);
    const date = new Date(picked + "T12:00:00").toLocaleDateString(locale(), { dateStyle: "full" });
    const bar = tag("header", "lab-board-bar", {},
      tag("strong", "", {}, icon("notebook-text", 16), t("diaryTitle")),
      tag("div", "lab-diary-date", {},
        button(t("previousDay"), async () => pick(days[index + 1]), { off: index === days.length - 1, small: true }),
        tag("span", "ds-chip-select", {}, date, box),
        button(t("nextDay"), async () => pick(days[index - 1]), { off: index === 0, small: true })));
    const body = tag("article", "", { "aria-live": "polite" }, note(t("loadingReport")));
    const refresh = current === picked;
    if (!refresh) {
      current = picked;
      root.replaceChildren(bar, body);
      root.scrollTop = 0;
    }
    void detail(picked).catch(() => undefined).then(page => {
      if (ticket !== load) return;
      const top = refresh ? root.scrollTop : 0;
      const opened = new Set(Array.from(root.querySelectorAll("details[open]"), el => el.getAttribute("data-part")));
      if (!page?.report) {
        body.replaceChildren(note(t("reportFailed")), button(t("tryAgain"), async () => { drawn = ""; show(view); }));
      } else {
        body.replaceChildren(...article(page));
        for (const el of Array.from(body.querySelectorAll("details"))) el.open = opened.has(el.dataset.part!);
      }
      if (refresh) root.replaceChildren(bar, body);
      root.scrollTop = top;
    });
  }
  return { root, side: tag("div"), open: () => false, show: (view: unknown) => show(view as DailyView) };
}
