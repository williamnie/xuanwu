import type { HumanFeedback } from "../domain/review/humanFeedback.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { bt } from "../i18n/text.ts";

export function humanFeedbackNotificationText(feedback: HumanFeedback | null): string {
  if (!feedback) return "";
  const labels = { received: bt("b.notifications.humanFeedbackPresentation.1"), executing: bt("b.notifications.humanFeedbackPresentation.2"), completed: bt("b.notifications.humanFeedbackPresentation.3"), needs_input: bt("b.notifications.humanFeedbackPresentation.4"), failed: bt("b.notifications.humanFeedbackPresentation.5"), cancelled: bt("b.notifications.humanFeedbackPresentation.6") };
  return [
    bt("b.notifications.humanFeedbackPresentation.7", { value: labels[feedback.status], review_request_id: feedback.review_request_id, review_revision: feedback.review_revision }),
    feedback.question ? bt("b.notifications.humanFeedbackPresentation.8", { question: feedback.question }) : "",
    feedback.run ? bt("b.notifications.humanFeedbackPresentation.9", { attempt: feedback.run.attempt, id: feedback.run.id }) : bt("b.notifications.humanFeedbackPresentation.10"),
    feedback.next_question ? bt("b.notifications.humanFeedbackPresentation.11", { next_question: feedback.next_question }) : "",
    bt("b.notifications.humanFeedbackPresentation.12")
  ].filter(Boolean).map(line => redactSensitiveText(line).slice(0, 600)).join("\n");
}
