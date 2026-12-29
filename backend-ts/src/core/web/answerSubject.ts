/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";
import { button, note, panelButton, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";
import { snoozePicker } from "./snooze.ts";

type Decision = AppSubjectRow["pending"][number];

export function answerSubject(question: Decision, stop: () => Promise<unknown>): HTMLElement {
  const status = note("");
  status.setAttribute("role", "status");
  let busy = false;
  const answer = async (value: { choiceId: string } | { text: string }) => {
    if (busy) return;
    if ("text" in value && !value.text.trim()) { status.textContent = t("answerNeedsText"); return; }
    busy = true;
    const body = { op: "answer", subjectKey: question.subjectKey, version: question.version, ...value };
    try { await subject("/api/subject", { ...body, requestId: await pendingId(question.subjectKey, body) }); }
    catch (error) { status.textContent = subjectError(error); }
    finally { busy = false; }
  };
  const input = tag("textarea", "ds-input", { rows: "2", maxlength: "4000", "aria-label": t("answerYourReply"), placeholder: t("answerYourReply") });
  const send = button(t("answerSend"), () => answer({ text: input.value }), { small: true, icon: "send" });
  const form = tag("div", "lab-answer-form", {}, input, send);
  const write = panelButton(t("answerWriteOwn"), "message-square", form, () => {
    later.close();
    input.focus();
  });
  const later = snoozePicker(question.subjectKey, () => {
    write.close();
    status.textContent = "";
  });
  const choices = (question.choices ?? []).map(one => button(one.label, () => answer({ choiceId: one.id }), { small: true }));
  const halt = button(t("stopFollowing"), stop, { small: true, icon: "circle-stop", title: t("stopFollowingHint") });
  return tag("div", "lab-review-fields lab-answer", {},
    tag("div", "lab-actions", {}, ...choices, write.trigger, later.trigger, halt),
    form, later.panel, status);
}
