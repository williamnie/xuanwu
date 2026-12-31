/// <reference lib="dom" />
import { localize, numberText, t, zh } from "./i18n.ts";
import { button, clockText, dayText, icon, type Kid, note, paint, requestCard, spokenCard, tag } from "./dom.ts";
import { homeOf, issueQuestion, waitingCount } from "./homeRows.ts";
import type { State } from "./state.ts";
import { ownerTodosPanel } from "./ownerTodos.ts";
import { sessionCorrectionsPanel } from "./sessionCorrection.ts";
import { dismissActions, snoozedSubjectsPanel, snoozeButton } from "./snooze.ts";
import { noticeCard } from "./noticeCard.ts";
import { answerSubject } from "./answerSubject.ts";
import { mergeUnknownActions, unknownActionCard, type UnknownActionRow } from "./unknownActions.ts";

interface Tools { go(page: string): void; issue(id: number): void; create(): void; stop(ref: string): Promise<unknown>; cancel?(ref: string): Promise<unknown>; onUnknownChanged?(): void; /** 打开输入框，回答这一件。 */ answer(ref: string): void }

/** 首页“待我处理”：要你拍板的、刚交付的、待办、在做的、提醒。 */
export function homePanel(tools: Tools) {
  const date = tag("time"), title = tag("h1");
  const add = tag("button", "ds-btn ds-btn--primary", { type: "button" });
  add.onclick = tools.create;
  const slot = tag("div"), decide = tag("span"), rest = tag("div", "lab-home-cards"), lists = tag("div", "lab-home-lists");
  const sessionCards = tag("div", "lab-home-cards");
  const checkingTitle = tag("h2", "ds-mono-label");
  const checkingBody = tag("div", "lab-home-cards");
  const checking = tag("section", "lab-home-box", { hidden: "" }, tag("header", "", {}, checkingTitle), checkingBody);
  const ownerTodos = ownerTodosPanel(id => tools.go(`followup/${id}`));
  const snoozed = snoozedSubjectsPanel();
  const corrections = sessionCorrectionsPanel(tools.go);
  const root = tag("section", "lab-home lab-today", {},
    tag("header", "lab-home-head", {}, tag("div", "", {}, title, date), add),
    tag("div", "lab-today-grid", {},
      tag("div", "lab-personal", {}, tag("section", "lab-decisions", {},
        tag("h2", "", {}, icon("inbox", 16), decide), tag("div", "lab-home-desk", {}, slot, rest, sessionCards)),
      checking, ownerTodos.root, snoozed.root, corrections.root),
      lists));
  localize(() => {
    root.ariaLabel = t("home");
    title.textContent = t("today");
    checkingTitle.textContent = t("unknownChecking");
    add.replaceChildren(icon("plus", 14), t("newTask"));
  });

  const when = (at: number) => `${dayText(at)} ${clockText(at)}`;
  const stop = (ref: string) => button(t("stop"), () => tools.stop(ref), { icon: "circle-stop", small: true, title: t("stopHint", ref) });
  const line = (tone: string, text: string, meta: string, detail: string, issue?: number, act?: Kid, ref?: string) => {
    const name = issue ? tag("button", "lab-home-name", { type: "button" }, text) : tag("span", "lab-home-name", {}, text);
    if (issue) name.onclick = () => tools.issue(issue);
    return tag("div", "lab-home-row", ref ? { "data-ref": ref } : {}, tag("span", "lab-progress-sign", { "data-tone": tone }, icon(tone === "running" ? "loader" : tone === "ok" ? "circle-check" : "clock-3", 16)),
      tag("div", "", {}, name, detail ? tag("p", "lab-home-result", {}, detail) : null, tag("span", "lab-home-meta", {}, meta)), act);
  };
  const box = (name: string, rows: Kid[], more?: HTMLElement) => rows.length
    ? tag("section", "lab-home-box", {}, tag("header", "", {}, tag("h2", "ds-mono-label", {}, name), more), ...rows) : null;
  const board = (text: string) => {
    const link = tag("button", "lab-home-link", { type: "button" }, text, icon("arrow-right", 13));
    link.onclick = () => tools.go("issues");
    return link;
  };

  return { root, slot, show(s: State, now: number, unknownRows?: UnknownActionRow[]): void {
    const home = homeOf(s, now), hasBoard = s.pages.some(page => page.id === "issues");
    ownerTodos.root.hidden = !s.subjectsVersion;
    ownerTodos.show(s.subjectsVersion && `${s.subjectsVersion}:${s.ownerDay ?? ""}`);
    snoozed.show(s.subjectsVersion);
    corrections.show(s.subjectsVersion);
    date.textContent = dayText(now);
    add.hidden = !hasBoard;
    const waiting = waitingCount(s);
    const activeDesk = s.waiting.filter(row => row.kind === "card" || row.kind === "countdown" || row.kind === "held");
    decide.textContent = waiting ? t("workCount", waiting) : activeDesk.length ? t("pending") : t("workQuiet");
    const quiet = !activeDesk.length && !waiting;
    const questions = new Map(s.subjectQuestions?.map(one => [one.subjectKey, one]));
    const visibleQuestions = home.questions.filter(todo => !s.subjectsVersion || questions.has(`todo:${todo.ref.slice(1)}:question`));
    const { picking } = home;
    const remote = s.pages.find(page => page.id === "remote")?.view as { takeoverHints?: Array<{ key: string; title: string; machine: string; project: string }> } | undefined;
    const hints = remote?.takeoverHints ?? [];
    const notices = s.subjectNotices ?? [];
    // 会话更新时保留主人在其它卡片上还没发出的回答。
    paint(sessionCards, [notices, notices.map(item => s.dismissible?.[item.key])], () =>
      notices.map(item => noticeCard(item, tools.go, s.dismissible?.[item.key])));
    const { open: openUnknowns, quiet: quietUnknowns } = mergeUnknownActions(s.waiting, unknownRows);
    checking.hidden = !openUnknowns.length && !quietUnknowns.length;
    paint(checkingBody, [openUnknowns, quietUnknowns], () => [
      ...openUnknowns.map(item => unknownActionCard(item, tools.onUnknownChanged)),
      quietUnknowns.length
        ? tag("details", "lab-summary-quiet", {},
          tag("summary", "", {}, t("unknownQuietToggle", String(quietUnknowns.length))),
          tag("div", "lab-summary-quiet-list", {}, ...quietUnknowns.map(item => unknownActionCard(item, tools.onUnknownChanged))),
        )
        : null,
    ]);
    paint(rest, [visibleQuestions, home.issues, quiet, s.subjectQuestions, picking], () => quiet ? [] : [
      ...picking.map(todo => requestCard(todo.ref, "warn", t("watchPick"), todo.title, [note(todo.known), snoozeButton(`todo:${todo.ref.slice(1)}:pickCommit`)],
        [button(t("watchOpen"), async () => tools.go(`watch/${todo.ref.slice(1)}`), { small: true }), stop(todo.ref)])),
      ...visibleQuestions.map(todo => {
        const question = questions.get(`todo:${todo.ref.slice(1)}:question`);
        if (todo.spoken && question) return spokenCard(todo.ref, todo.next, "", [answerSubject(question, () => tools.stop(todo.ref))], []);
        return requestCard(todo.ref, "warn", t("askingYou"), todo.title, [todo.next ? tag("div", "detail", {}, todo.next) : null, question ? answerSubject(question, () => tools.stop(todo.ref)) : null],
          question ? [] : [button(t("answer"), async () => tools.answer(`${todo.ref} ${todo.title}`), { small: true }), stop(todo.ref)]);
      }),
      ...home.issues.map(one => requestCard(one.ref, "warn", one.project || t("needsYou"), one.title, [one.note ? tag("div", "detail", {}, one.note) : null],
        [button(t("answer"), async () => tools.answer(`${one.ref} ${one.title}`), { small: true }), button(t("seeIssue"), async () => tools.issue(one.id), { small: true }),
          ...dismissActions(issueQuestion(one.id), one.dismissVersion)])),
    ]);
    const scheduled = s.waiting.filter(item => item.kind === "later");
    const started = s.waiting.filter(item => item.kind === "started");
    paint(lists, [home.delivered, home.todos, home.doing, home.queued, hasBoard, s.alarms, hints, scheduled, started], () => [
      box(t("workRunning"), [
        ...home.doing.map(one => line("running", one.title, `${one.ref} · ${when(one.at)}`, one.note, one.issue, one.job && stop(one.job), one.ref)),
        ...started.map(one => line("running", one.text.split("\n", 1)[0] || one.ref, one.ref, one.note || t("working"), undefined, undefined, one.ref)),
        home.queued ? tag("div", "lab-home-row", {}, note(t("queuedMore", numberText(home.queued)))) : null,
      ].filter(Boolean)),
      ...[true, false].map(waiting => box(t(waiting ? "workWaiting" : "todoList"), [
        ...home.todos.filter(todo => !!todo.waiting === waiting).map(todo => line(waiting ? "waiting" : "idle", todo.title,
          [todo.ref, todo.by === zh.owner ? t("requestedByYou") : t("proposedBy", todo.by), todo.nextAt ? t("lookAgain", when(todo.nextAt)) : ""].filter(Boolean).join(" · "),
          [todo.sessionTask || todo.watch ? todo.known : "", todo.next ? t("nextStep", todo.next) : ""].filter(Boolean).join(" · "), undefined,
          todo.sessionTask || todo.watch ? tag("div", "lab-actions", {},
            button(t("watchOpen"), async () => tools.go(`${todo.watch ? "followup" : todo.takeover ? "takeover" : "watch"}/${todo.ref.slice(1)}`), { small: true }), stop(todo.ref)) : stop(todo.ref), todo.ref)),
        ...(waiting ? scheduled.map(one => line("waiting", one.text.split("\n", 1)[0] || one.ref, one.ref,
          one.when || (one.dueAt ? t("autoAt", dayText(one.dueAt), clockText(one.dueAt)) : t("scheduled")), undefined,
          tools.cancel ? button(t("cancel"), () => tools.cancel!(one.ref), { icon: "x", danger: true, small: true }) : null, one.ref)) : []),
      ])),
      box(t("delivered"), home.delivered.map(one => line("ok", one.title, `${one.ref} · ${when(one.at)}`, one.result, one.issue,
        one.review ? button(t("followupEvidence"), async () => tools.go(`review/${one.review}`), { small: true }) :
          one.watch ? button(t("watchOpen"), async () => tools.go(`followup/${one.ref.slice(1)}`), { small: true }) : null, one.ref)), hasBoard ? board(t("board")) : undefined),
      box(t("alarms"), s.alarms.filter(alarm => !alarm.paused).slice(0, 5).map(alarm => line("idle", alarm.text, when(alarm.at), "", undefined,
        button(t("cancel"), () => tools.stop(alarm.ref), { icon: "x", small: true }), alarm.ref))),
      box(t("takeoverHints"), hints.map(one => line("idle", one.title, [one.project, one.machine].filter(Boolean).join(" · "), "", undefined,
        button(t("watchSource"), async () => tools.go(`remote/${encodeURIComponent(one.key)}`), { small: true })))),
    ]);
  } };
}
