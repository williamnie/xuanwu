/// <reference lib="dom" />
import type { AppSubjectCommits } from "../../app/appSubjectsContract.ts";
import { button, note, tag } from "./dom.ts";
import { localize, t } from "./i18n.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";

const field = (label: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), input);

export function watchRequestPanel(subjectKey: string, go: (to: string) => void) {
  const root = tag("details", "lab-turn", {}, tag("summary", "lab-home-name", {}, t("watchNext")));
  const path = tag("input", "ds-input", { maxlength: "2048", placeholder: "docs/guide.md" });
  const base = tag("select", "ds-input"), time = tag("input", "ds-input", { type: "datetime-local" });
  const status = note(""), zone = note("");
  status.setAttribute("role", "status");
  let version = "", loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    status.textContent = t("loadingSession");
    try {
      const [options, clock] = await Promise.all([
        subject<AppSubjectCommits>(`/api/subjects?view=commits&key=${encodeURIComponent(subjectKey)}`),
        subject<{ zone: string }>("/api/subjects?view=today"),
      ]);
      version = options.version;
      zone.textContent = t("watchZone", clock.zone);
      base.replaceChildren(tag("option", "", { value: "" }, t("watchBase")),
        ...options.commits.map(one => tag("option", "", { value: one.sha }, `${one.sha.slice(0, 12)}  ${one.title}`)));
      status.textContent = options.commits.length ? "" : t("watchNoCommits");
    } catch (error) { status.textContent = subjectError(error); }
    finally { loading = false; }
  };
  root.ontoggle = () => { if (root.open && !version) void load(); };
  const send = button(t("watchNext"), async () => {
    const [day, at] = time.value.split("T");
    if (!path.value.trim() || !base.value || !version || !day || !at) { status.textContent = t("watchRequired"); return; }
    try {
      const { at: reportBy } = await subject<{ at: number }>(`/api/subjects?view=wallTime&day=${encodeURIComponent(day)}&time=${encodeURIComponent(at)}`);
      const payload = { op: "watchNext", subjectKey, version, path: path.value.trim(), baseSha: base.value, reportBy };
      const answer = await subject<{ result: { todoId: number } }>("/api/subject", { ...payload, requestId: await pendingId(subjectKey, payload) });
      if (root.isConnected) go(`watch/${answer.result.todoId}`);
    } catch (error) { status.textContent = subjectError(error); }
  }, { small: true });
  root.append(tag("div", "lab-review-fields", {}, field(t("watchPath"), path), field(t("watchBase"), base), field(t("watchReportBy"), time), zone,
    tag("div", "lab-actions", {}, send, button(t("watchReloadVersions"), load, { small: true })), status));
  return root;
}

interface WatchView {
  subjectKey: string; version: string; sessionKey: string; path: string; baseSha: string; reportBy: number; known: string;
  nextAt: number | null; selected?: string; deliveryId?: string; canPick: boolean;
  candidates: Array<{ oid: string; merge: boolean; subject?: string; committedAt?: number }>;
}

export function watchResultPanel(version: () => string | undefined, zone: () => string | undefined, go: (to: string) => void, stop: (ref: string) => Promise<unknown>) {
  const root = tag("section", "lab-home"), body = tag("article", "lab-home-box");
  const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: zone() });
  const title = tag("h1"), back = button("", async () => go(""), { small: true });
  root.append(tag("header", "lab-home-head", {}, title, back), body);
  localize(() => { title.textContent = t("watchNext"); back.textContent = t("home"); });
  let last = "", generation = 0;
  function show(_view: unknown, id: string) {
    const key = `${id}:${version() ?? ""}:${zone() ?? ""}`;
    if (!/^\d+$/.test(id) || key === last) return;
    last = key;
    const mine = ++generation, subjectKey = `todo:${id}`;
    void subject<WatchView>(`/api/subjects?view=sessionTask&key=${encodeURIComponent(subjectKey)}`).then(task => {
      if (mine !== generation) return;
      const error = note("");
      error.setAttribute("role", "status");
      body.replaceChildren(tag("header", "", {}, tag("h2", "", {}, task.path),
        button(t("watchSource"), async () => go(`remote/${encodeURIComponent(task.sessionKey)}`), { small: true })),
      tag("div", "lab-review-body", {},
        tag("p", "", {}, t("watchBase"), " ", tag("code", "lab-code", {}, task.baseSha)),
        note(t("watchReportTime", when(task.reportBy))),
        task.nextAt ? note(t("lookAgain", when(task.nextAt))) : null, task.known ? note(task.known) : null,
        task.selected ? tag("p", "", {}, t("watchSelected"), " ", tag("code", "lab-code", {}, task.selected)) : null,
        task.deliveryId ? button(t("watchReview"), async () => go(`review/${task.deliveryId}`), { small: true }) : null,
        task.canPick && task.candidates.length ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("watchPick")),
          ...task.candidates.map(candidate => tag("div", "lab-home-row", {}, tag("div", "", {},
            candidate.subject ? tag("strong", "lab-home-name", {}, candidate.subject) : null,
            tag("code", "lab-code", {}, candidate.oid),
            candidate.committedAt ? note(when(candidate.committedAt)) : null, candidate.merge ? note(t("watchMerge")) : null),
            button(t("watchChoose"), async () => {
              try {
                const payload = { op: "pickWatchCommit", subjectKey, version: task.version, sha: candidate.oid };
                await subject("/api/subject", { ...payload, requestId: await pendingId(subjectKey, payload) });
                last = "";
                show(undefined, id);
              } catch (failure) { error.textContent = subjectError(failure); }
            }, { small: true })))) : null,
        task.canPick || task.deliveryId ? button(t("stop"), () => stop(`T${id}`), { small: true }) : null, error));
    }).catch(error => {
      if (mine === generation) body.replaceChildren(note(subjectError(error)), button(t("tryAgain"), async () => { last = ""; show(undefined, id); }, { small: true }));
    });
  }
  return { root, side: tag("div"), open: () => false, show };
}
