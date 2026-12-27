/// <reference lib="dom" />
import type { AppWatchSummary } from "../../app/appSubjectsContract.ts";
import { button, note, prose, tag } from "./dom.ts";
import { localize, t } from "./i18n.ts";
import { subject, subjectError } from "./reviewPanel.ts";

type Evidence = { criterion: string; value: string; ref: string };
type Detail = {
  subjectKey: string; version: string; title: string; state: string; summary: AppWatchSummary;
  confirmed: Evidence[]; conflicts: Array<{ criterion: string; alternatives: Evidence[] }>;
  draft?: { text: string; waiting: string[] };
  ownerStep?: { title: string; day: string };
};
const labels = { once: "followupOnce", ongoing: "followupOngoing", periodic: "followupPeriodic", nextCommit: "watchNext", reminder: "followupReminder" } as const;
export function followupPanel(version: () => string | undefined, zone: () => string | undefined, go: (route: string) => void, stop: (ref: string) => Promise<unknown>) {
  const root = tag("section", "lab-home"), article = tag("article", "lab-home-box"), title = tag("h1");
  const back = button("", async () => go(""), { small: true }), status = note("");
  status.setAttribute("role", "status");
  root.append(tag("header", "lab-home-head", {}, title, back), article);
  let cursor = "", latest = 0, shown = "";
  let pending: { key: string; version: string; id: string } | undefined;
  const at = (value: number) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: zone() });
  localize(() => {
    title.textContent = t("watchOpen");
    back.textContent = t("home");
    if (shown) { cursor = ""; show(undefined, shown); }
  });
  function show(_view: unknown, id: string) {
    const key = `${id}:${version() ?? ""}:${zone() ?? ""}`;
    if (!/^[1-9]\d*$/.test(id) || cursor === key) return;
    if (shown !== id) status.textContent = "";
    shown = id;
    cursor = key;
    const mine = ++latest, subjectKey = `todo:${id}`;
    void subject<Detail>(`/api/subjects?view=watch&key=${encodeURIComponent(subjectKey)}`).then(view => {
      if (mine !== latest) return;
      const { summary } = view, mode = t(labels[summary.mode]);
      const issue = view.state === "open" ? "" : view.state === "stopped" ? t("followupStopped") : t("followupDone");
      const evidence = (one: Evidence) => tag("p", "", {}, one.value, " · ", one.ref);
      article.replaceChildren(tag("header", "", {}, tag("h2", "", {}, view.title), note([mode, issue].filter(Boolean).join(" · "))),
        tag("div", "lab-review-body", {}, view.state === "open" && summary.waitingFor ? note(t("followupWaitingFor", summary.waitingFor)) : null,
          summary.sourceLabel ? note(t("followupSource", summary.sourceLabel)) : null,
          summary.lastSuccessAt === null ? null : note(t("followupLastChecked", at(summary.lastSuccessAt))),
          summary.lastObservation ? note(summary.lastObservation) : null,
          summary.unavailableReason ? note(summary.unavailableReason) : null,
          summary.intervalMinutes ? note(t("followupFrequency", summary.intervalMinutes)) : null,
          summary.nextAt ? note(t("lookAgain", at(summary.nextAt))) : null,
          view.state === "open" && summary.reportBy ? note(t("watchReportTime", at(summary.reportBy))) : null, note(t("followupFinish", summary.finishWhen)),
          view.ownerStep ? note(t("followupOwnerStep", view.ownerStep.title, view.ownerStep.day)) : null,
          view.draft ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("followupDraft")), prose(view.draft.text),
            button(t("copy"), () => navigator.clipboard.writeText(view.draft!.text), { small: true })) : null,
          view.confirmed.length ? tag("details", "", {}, tag("summary", "lab-home-name", {}, t("followupEvidence")), ...view.confirmed.map(evidence)) : null,
          view.conflicts.length ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("followupConflict")), ...view.conflicts.flatMap(one => one.alternatives.map(evidence))) : null,
          view.state === "open" ? tag("div", "lab-actions", {},
            summary.mode === "reminder" ? null : button(t("followupCheckNow"), async () => {
              const payload = { op: "checkNow", subjectKey, version: view.version };
              try {
                if (!pending || pending.key !== subjectKey || pending.version !== view.version) pending = { key: subjectKey, version: view.version, id: crypto.randomUUID() };
                await subject("/api/subject", { ...payload, requestId: pending.id });
                pending = undefined;
                status.textContent = t("followupCheckQueued");
                cursor = "";
                show(undefined, id);
              } catch (error) { status.textContent = subjectError(error); }
            }, { small: true }), button(t("stop"), () => stop(`T${id}`), { small: true })) : null, status));
    }).catch(error => {
      if (mine === latest) article.replaceChildren(note(subjectError(error)), button(t("tryAgain"), async () => { cursor = ""; show(undefined, id); }, { small: true }));
    });
  }
  return { root, side: tag("div"), open: () => false, show };
}
