/// <reference lib="dom" />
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
    if ("text" in value && !value.text.trim()) { status.textContent = "先写一句答复。"; return; }
    busy = true;
    const body = { op: "answer", subjectKey: question.subjectKey, version: question.version, ...value };
    try { await subject("/api/subject", { ...body, requestId: await pendingId(question.subjectKey, body) }); }
    catch (error) { status.textContent = subjectError(error); }
    finally { busy = false; }
  };
  const input = tag("textarea", "ds-input", { rows: "2", maxlength: "4000", "aria-label": "你的答复" });
  return tag("div", "lab-review-fields", {},
    tag("div", "lab-actions", {}, ...(question.choices ?? []).map(one => button(one.label, () => answer({ choiceId: one.id }), { small: true }))),
    tag("details", "", {}, tag("summary", "lab-home-name", {}, "说点别的"), input,
      button("送回答复", () => answer({ text: input.value }), { small: true })),
    snoozeButton(question.subjectKey), status);
}
