/// <reference lib="dom" />
import { t, calendarDate, locale } from "./i18n.ts";
import type { DailyPage, DailyView } from "../packages/daily/daily.ts";
import { button, icon, note, tag } from "./dom.ts";
import { listbox } from "./listbox.ts";

/** 全局摘要可能合并多个项目。筛选时只取日报归档时明确标过项目的原始记录。 */
export function diaryEntries(groups: DailyPage["groups"], project: string) {
  return groups.filter(group => group.project === project).flatMap(group => group.lines.map(line => {
    const hit = /^Issue #(\d+) · ([\s\S]*)$/.exec(line);
    return hit ? { issue: Number(hit[1]), text: hit[2] } : { text: line };
  }));
}

function projectArticle(page: DailyPage, project: string) {
  const rows = diaryEntries(page.groups, project);
  return [
    tag("div", "lab-diary-intro", {}, tag("h1", "", {}, project)),
    rows.length ? tag("section", "lab-diary-project", {}, ...rows.map(row => row.issue
      ? tag("div", "lab-diary-issue", {}, tag("a", "", { href: "#issues/" + row.issue }, "#" + row.issue), tag("span", "", {}, row.text))
      : tag("p", "", {}, row.text))) : note(t("noProjectDay")),
  ];
}

function fold(key: string, label: string, content: HTMLElement[]) {
  return tag("details", "lab-diary-fold", { "data-part": key },
    tag("summary", "", {}, label, icon("chevron-right", 13)),
    tag("div", "lab-diary-notes", {}, ...content));
}

/** 玄武写的回话和主人自己发的，一上一下。 */
function draftsSection(drafts: NonNullable<DailyPage["drafts"]>) {
  return tag("section", "lab-diary-drafts", {}, tag("h2", "", {}, t("diaryDrafts")), note(t("diaryDraftsHint")),
    ...drafts.map(({ who, asked, draft, real }) => tag("dl", "", {},
      tag("dt", "", {}, who), tag("dd", "", {}, asked),
      tag("dt", "", {}, t("diaryDraft")), tag("dd", "", {}, draft),
      tag("dt", "", {}, t("diaryReal")), tag("dd", "", {}, real))));
}

function article({ report, groups, drafts = [] }: DailyPage) {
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
    drafts.length > 0 && draftsSection(drafts),
    routine.length > 0 && tag("footer", "", {}, tag("strong", "", {}, t("diaryRoutine")), ...routine.map(p => tag("p", "", {}, p.text))),
  ].filter((node): node is HTMLElement => !!node);
}

export function dailyPanel(detail: (day: string) => Promise<DailyPage | undefined>) {
  const root = tag("section", "lab-diary", { "aria-label": t("diary") });
  const scroll = tag("div", "lab-diary-scroll", { tabindex: "0" });
  let project = "", picked = "", drawn = "", load = 0, current = "";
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
    const date = listbox("lab-diary-days", { "aria-label": t("pickDate") }, "ds-chip-select", days, index,
      (i, isTrigger) => [tag("span", "", {}, isTrigger
        ? new Date(days[i] + "T12:00:00").toLocaleDateString(locale(), { dateStyle: "full" })
        : calendarDate(days[i]))],
      day => {
        pick(day);
        root.querySelector<HTMLButtonElement>(".lab-diary-date [role=combobox]")?.focus({ preventScroll: true });
      });
    const bar = tag("header", "", {},
      tag("strong", "", {}, icon("notebook-text", 16), t("diaryTitle")),
      tag("div", "lab-diary-date", {},
        button(t("previousDay"), async () => pick(days[index + 1]), { off: index === days.length - 1, small: true }),
        tag("div", "lab-diary-picker", {}, date.trigger, date.menu),
        button(t("nextDay"), async () => pick(days[index - 1]), { off: index === 0, small: true })));
    const body = tag("article", "", { "aria-live": "polite" }, note(t("loadingReport")));
    const refresh = current === picked;
    if (!refresh) {
      current = picked;
      scroll.replaceChildren(body);
      root.replaceChildren(bar, scroll);
      scroll.scrollTop = 0;
    }
    void detail(picked).catch(() => undefined).then(page => {
      if (ticket !== load) return;
      const top = refresh ? scroll.scrollTop : 0;
      const opened = new Set(Array.from(root.querySelectorAll("details[open]"), el => el.getAttribute("data-part")));
      if (!page?.report) {
        body.replaceChildren(note(t("reportFailed")), button(t("tryAgain"), async () => { drawn = ""; show(view); }));
      } else {
        const names = new Set(page.groups.map(group => group.project).filter(Boolean));
        if (project) names.add(project);
        const display = () => {
          body.replaceChildren(...(project ? projectArticle(page, project) : article(page)));
          for (const el of Array.from(body.querySelectorAll("details"))) el.open = opened.has(el.dataset.part!);
        };
        const options = ["", ...names];
        const filter = listbox("lab-diary-projects", { "aria-label": t("filterProjects") }, "ds-chip-select",
          options, options.indexOf(project), i => [tag("span", "", {}, options[i] || t("allProjects"))], changeProject);
        function changeProject(value: string) {
          if (!project) {
            opened.clear();
            for (const el of Array.from(body.querySelectorAll("details[open]"))) opened.add(el.getAttribute("data-part"));
          }
          project = value;
          display();
          scroll.scrollTop = 0;
        }
        bar.firstElementChild!.after(tag("div", "lab-diary-picker lab-diary-filter", {}, filter.trigger, filter.menu));
        display();
      }
      if (refresh) {
        scroll.replaceChildren(body);
        root.replaceChildren(bar, scroll);
      }
      scroll.scrollTop = top;
    });
  }
  return { root, side: tag("div"), open: () => false, show: (view: unknown) => show(view as DailyView) };
}
