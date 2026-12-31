import {
  button,
  clockText,
  dayText,
  note,
  paint,
  prose,
  requestCard,
  spokenCard,
  tag,
  type State,
} from "../../../backend-ts/src/core/web/dom.ts";
import { homeOf, issueQuestion } from "../../../backend-ts/src/core/web/homeRows.ts";
import { ownerTodosPanel } from "../../../backend-ts/src/core/web/ownerTodos.ts";
import { dismissActions, snoozedSubjectsPanel, snoozeButton } from "../../../backend-ts/src/core/web/snooze.ts";
import { answerSubject } from "../../../backend-ts/src/core/web/answerSubject.ts";
import { subject, subjectError } from "../../../backend-ts/src/core/web/reviewPanel.ts";
import { noticeCard } from "../../../backend-ts/src/core/web/noticeCard.ts";
import { sessionCorrectionsPanel } from "../../../backend-ts/src/core/web/sessionCorrection.ts";
import { subjectNotices, type SubjectNotice } from "../../../backend-ts/src/core/web/subjectNotices.ts";
import {
  mergeUnknownActions,
  unknownActionCard,
  type UnknownActionRow,
} from "../../../backend-ts/src/core/web/unknownActions.ts";
import type { AppSubjects } from "../../../backend-ts/src/app/appSubjectsContract.ts";
import { localize, t } from "../../../backend-ts/src/core/web/i18n.ts";
import { ui } from "./ui.ts";
import { action, type Go } from "./views.ts";

// 从最近完成进入时，在待办页展开选中的结果。
export function inbox(
  go: Go,
  stop: (ref: string) => Promise<unknown>,
  answer: (ref: string) => void,
  onUnknownChanged?: () => void,
) {
  const owner = ownerTodosPanel((id) => go("followup/" + id));
  const snoozed = snoozedSubjectsPanel();
  const corrections = sessionCorrectionsPanel(go);
  const date = tag("time"),
    result = tag("section", "todo-result"),
    slot = tag("div"),
    notices = tag("div", "pending"),
    pending = tag("div", "pending"),
    checkingBody = tag("div", "pending"),
    checkingHead = tag("h2", "ds-mono-label"),
    checking = tag("section", "lab-home-box", { hidden: "" }, tag("header", "", {}, checkingHead), checkingBody);
  const summary = tag("summary"),
    tracking = tag("div");
  const more = tag("details", "tracking", {}, summary, tracking);
  const add = owner.toggle;
  const heading = tag("h1"), addLabel = tag("span");
  add.className = "action solid";
  add.append(addLabel);
  const root = tag(
    "section",
    "inbox",
    {},
    tag("header", "line", {}, heading, date, add),
    result,
    slot,
    pending,
    notices,
    checking,
    owner.root,
    snoozed.root,
    corrections.root,
    more,
  );
  localize(() => {
    heading.textContent = root.ariaLabel = ui("待办", "To-dos");
    addLabel.textContent = t("ownerCreate");
    checkingHead.textContent = t("unknownChecking");
  });
  const halt = (ref: string) => button(t("stop"), () => stop(ref), { icon: "circle-stop", small: true });
  const open = (label: string, path: string) => button(label, async () => go(path), { small: true });
  const reply = (ref: string, title: string) => button(t("answer"), async () => answer(ref + " " + title), { small: true });
  const when = (at: number) => dayText(at) + " " + clockText(at);

  function drawNotices(items: SubjectNotice[], versions?: State["dismissible"]) {
    paint(notices, [items, items.map(item => versions?.[item.key])], () =>
      items.map(item => noticeCard(item, go, versions?.[item.key])),
    );
  }

  let version: string | undefined;
  function showNotices(s: State) {
    // 旧中枢只有总数，进待办时补读一次。迟到的结果不能盖掉更新后的列表。
    if (s.subjectNotices || !s.subjectCounts?.waiting || !s.subjectsVersion) {
      version = undefined;
      return drawNotices(s.subjectNotices ?? [], s.dismissible);
    }
    if (version === s.subjectsVersion) return;
    const current = version = s.subjectsVersion;
    paint(notices, "loading", () => [note(ui("正在读取待办…", "Loading to-dos…"))]);
    void subject<AppSubjects>("/api/subjects").then(({ rows }) => {
      if (version === current) drawNotices(subjectNotices(rows));
    }).catch((error) => {
      if (version !== current) return;
      version = undefined;
      paint(notices, "error", () => [note(subjectError(error))]);
    });
  }

  function show(s: State, now: number, ref: string, unknownRows?: UnknownActionRow[]) {
    const todo = ref && s.todos.find((one) => one.ref === ref && one.state === "done");
    result.hidden = !ref;
    paint(result, [ref, todo], () => {
      root.scrollTop = 0;
      if (!ref) return [];
      return [
        tag(
          "div",
          "line",
          {},
          note(todo ? ui("已完成", "Completed") + " · " + when(todo.at) : ui("已不在最近完成中", "No longer in recent results")),
          action(t("collapse"), () => go("home"), "chevron-up"),
        ),
        todo && tag("h2", "", {}, todo.title),
        todo && (todo.known.trim() ? prose(todo.known) : note(ui("没有附加说明。", "No additional notes."))),
      ];
    });
    date.textContent = dayText(now);
    owner.root.hidden = add.hidden = !s.subjectsVersion;
    owner.show(s.subjectsVersion && s.subjectsVersion + ":" + s.ownerDay);
    snoozed.show(s.subjectsVersion);
    corrections.show(s.subjectsVersion);
    showNotices(s);
    const { open: openUnknowns, quiet: quietUnknowns } = mergeUnknownActions(s.waiting, unknownRows);
    checking.hidden = !openUnknowns.length && !quietUnknowns.length;
    paint(checkingBody, [openUnknowns, quietUnknowns], () => [
      ...openUnknowns.map(item => unknownActionCard(item, onUnknownChanged)),
      quietUnknowns.length
        ? tag("details", "summary-quiet", {},
          tag("summary", "", {}, t("unknownQuietToggle", String(quietUnknowns.length))),
          tag("div", "summary-quiet-list", {}, ...quietUnknowns.map(item => unknownActionCard(item, onUnknownChanged))),
        )
        : null,
    ]);
    const h = homeOf(s, now);
    const questions = new Map(s.subjectQuestions?.map((q) => [q.subjectKey, q]));
    paint(pending, [h.picking, h.questions, h.issues, s.subjectQuestions, !!s.subjectsVersion], () => [
      ...h.picking.map((one) =>
        requestCard(
          one.ref,
          "warn",
          t("watchPick"),
          one.title,
          [note(one.known)],
          [
            open(t("watchOpen"), "watch/" + one.ref.slice(1)),
            halt(one.ref),
            snoozeButton("todo:" + one.ref.slice(1) + ":pickCommit"),
          ],
        ),
      ),
      ...h.questions.map((one) => {
        const question = questions.get("todo:" + one.ref.slice(1) + ":question");
        if (s.subjectsVersion && !question) return null;
        if (one.spoken && question) return spokenCard(one.ref, one.next, "", [answerSubject(question, () => stop(one.ref))], []);
        return requestCard(
          one.ref,
          "warn",
          t("askingYou"),
          one.title,
          [one.next && note(one.next), question && answerSubject(question, () => stop(one.ref))],
          question ? [] : [reply(one.ref, one.title), halt(one.ref)],
        );
      }),
      ...h.issues.map((one) =>
        requestCard(
          one.ref,
          "warn",
          one.project || t("needsYou"),
          one.title,
          [one.note && note(one.note)],
          [reply(one.ref, one.title), open(t("seeIssue"), "issues/" + one.id), ...dismissActions(issueQuestion(one.id), one.dismissVersion)],
        ),
      ),
    ]);

    const alarms = s.alarms.filter((a) => !a.paused);
    const scheduled = s.waiting.filter((a) => a.kind === "later" || a.kind === "started");
    const count = h.doing.length + h.todos.length + h.queued + alarms.length + scheduled.length;
    more.hidden = !count;
    summary.textContent = ui("跟进与提醒", "Follow-ups and reminders") + " · " + count;
    const line = (title: string, detail: string, ref?: string, path?: string) =>
      tag(
        "div",
        "tracking-row",
        ref ? { "data-ref": ref } : {},
        tag(
          "div",
          "",
          {},
          path ? action(title, () => go(path), "", "tracking-link") : tag("span", "", {}, title),
          detail && note(detail),
        ),
        ref && (ref.startsWith("R") ? button(t("cancel"), () => stop(ref), { small: true }) : halt(ref)),
      );
    paint(tracking, [h.doing, h.todos, h.queued, alarms, scheduled], () => [
      ...h.doing.map((j) => line(j.title, j.note || t("working"), j.job, j.issue ? "issues/" + j.issue : undefined)),
      h.queued ? open(t("queuedMore", String(h.queued)), "issues") : null,
      ...scheduled.map((a) => line(a.text.split("\n", 1)[0] || a.ref, a.kind === "later" ? (a.when || (a.dueAt ? t("autoAt", dayText(a.dueAt), clockText(a.dueAt)) : t("scheduled"))) : t("working"), a.ref)),
      ...h.todos.map((one) =>
        line(
          one.title,
          [one.known, one.next, one.nextAt && when(one.nextAt)].filter(Boolean).join(" · "),
          one.ref,
          one.watch || one.sessionTask
            ? (one.watch ? "followup/" : one.takeover ? "takeover/" : "watch/") + one.ref.slice(1)
            : undefined,
        ),
      ),
      ...alarms.map((a) => line(a.text, when(a.at), a.ref)),
    ]);
  }
  return { root, slot, show };
}
