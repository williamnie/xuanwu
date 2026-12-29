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
import { homeOf } from "../../../backend-ts/src/core/web/homeRows.ts";
import { ownerTodosPanel } from "../../../backend-ts/src/core/web/ownerTodos.ts";
import { snoozedSubjectsPanel, snoozeButton } from "../../../backend-ts/src/core/web/snooze.ts";
import { answerSubject } from "../../../backend-ts/src/core/web/answerSubject.ts";
import { subject, subjectError } from "../../../backend-ts/src/core/web/reviewPanel.ts";
import { subjectNotices, type SubjectNotice } from "../../../backend-ts/src/core/web/subjectNotices.ts";
import type { AppSubjects } from "../../../backend-ts/src/app/appSubjectsContract.ts";
import { t } from "../../../backend-ts/src/core/web/i18n.ts";
import { action, type Go } from "./views.ts";

// 从最近完成进入时，在待办页展开选中的结果。
export function inbox(go: Go, stop: (ref: string) => Promise<unknown>, answer: (ref: string) => void) {
  const owner = ownerTodosPanel((id) => go("followup/" + id));
  const snoozed = snoozedSubjectsPanel();
  const date = tag("time"),
    result = tag("section", "todo-result"),
    slot = tag("div"),
    notices = tag("div", "pending"),
    pending = tag("div", "pending");
  const summary = tag("summary"),
    tracking = tag("div");
  const more = tag("details", "tracking", {}, summary, tracking);
  const add = owner.root.querySelector<HTMLButtonElement>("header .ds-icon-btn")!;
  add.className = "action solid";
  add.append("添加待办");
  // 新增的始终是今天的待办，避免在其他日期里保存后看不到它。
  const today = owner.root.querySelector<HTMLButtonElement>("header .lab-actions button")!;
  add.addEventListener("click", () => {
    if (add.getAttribute("aria-expanded") === "true" && today.getAttribute("aria-pressed") !== "true") today.click();
  });
  const root = tag(
    "section",
    "inbox",
    { "aria-label": "待办" },
    tag("header", "line", {}, tag("h1", "", {}, "待办"), date, add),
    result,
    slot,
    pending,
    notices,
    owner.root,
    snoozed.root,
    more,
  );
  const halt = (ref: string) => button(t("stop"), () => stop(ref), { icon: "circle-stop", small: true });
  const open = (label: string, path: string) => button(label, async () => go(path), { small: true });
  const reply = (ref: string, title: string) => button(t("answer"), async () => answer(ref + " " + title), { small: true });
  const when = (at: number) => dayText(at) + " " + clockText(at);

  function drawNotices(items: SubjectNotice[]) {
    paint(notices, items, () => items.map(({ key, title, question, session }) => {
      const kind = session ? "Agent 会话" : key.startsWith("delivery:") ? "核对交付" : "提醒";
      const card = requestCard(t("needsYou"), "warn", kind, title, [
        question !== title && note(question),
        key.startsWith("card:approval:session:") && note(t("sessionReplyApproval")),
      ], [
        session && open(t("watchSource"), "remote/" + encodeURIComponent(session)),
        snoozeButton(key),
      ]);
      card.dataset.ref = key;
      return card;
    }));
  }

  let version: string | undefined;
  function showNotices(s: State) {
    // 旧中枢只有总数，进待办时补读一次。迟到的结果不能盖掉更新后的列表。
    if (s.subjectNotices || !s.subjectCounts?.waiting || !s.subjectsVersion) {
      version = undefined;
      return drawNotices(s.subjectNotices ?? []);
    }
    if (version === s.subjectsVersion) return;
    const current = version = s.subjectsVersion;
    paint(notices, "loading", () => [note("正在读取待办…")]);
    void subject<AppSubjects>("/api/subjects").then(({ rows }) => {
      if (version === current) drawNotices(subjectNotices(rows));
    }).catch((error) => {
      if (version !== current) return;
      version = undefined;
      paint(notices, "error", () => [note(subjectError(error))]);
    });
  }

  function show(s: State, now: number, ref: string) {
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
          note(todo ? "已完成 · " + when(todo.at) : "已不在最近完成中"),
          action("收起", () => go("home"), "chevron-up"),
        ),
        todo && tag("h2", "", {}, todo.title),
        todo && (todo.known.trim() ? prose(todo.known) : note("没有附加说明。")),
      ];
    });
    date.textContent = dayText(now);
    owner.root.hidden = add.hidden = !s.subjectsVersion;
    owner.show(s.subjectsVersion && s.subjectsVersion + ":" + s.ownerDay);
    snoozed.show(s.subjectsVersion);
    showNotices(s);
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
          [reply(one.ref, one.title), open(t("seeIssue"), "issues/" + one.id)],
        ),
      ),
    ]);

    const alarms = s.alarms.filter((a) => !a.paused);
    const count = h.doing.length + h.todos.length + h.queued + alarms.length;
    more.hidden = !count;
    summary.textContent = "跟进与提醒 · " + count;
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
    paint(tracking, [h.doing, h.todos, h.queued, alarms], () => [
      ...h.doing.map((j) => line(j.title, j.note || t("working"), j.job, j.issue ? "issues/" + j.issue : undefined)),
      h.queued ? open(t("queuedMore", String(h.queued)), "issues") : null,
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
