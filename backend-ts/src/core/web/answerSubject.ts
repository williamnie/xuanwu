/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";
import { button, note, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";
import { snoozeButton } from "./snooze.ts";

type Decision = AppSubjectRow["pending"][number];

export function answerSubject(question: Decision): HTMLElement {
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
  const input = tag("textarea", "ds-input", { rows: "2", maxlength: "4000", "aria-label": t("answerYourReply") });
  return tag("div", "lab-review-fields", {},
    tag("div", "lab-actions", {}, ...(question.choices ?? []).map(one => button(one.label, () => answer({ choiceId: one.id }), { small: true }))),
    tag("details", "", {}, tag("summary", "lab-home-name", {}, t("answerWriteOwn")), input,
      button(t("answerSend"), () => answer({ text: input.value }), { small: true })),
    snoozeButton(question.subjectKey), status);
}
