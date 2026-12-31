import { button, note, requestCard } from "./dom.ts";
import { t } from "./i18n.ts";
import { dismissActions, snoozeButton } from "./snooze.ts";
import type { SubjectNotice } from "./subjectNotices.ts";

/** 桌面和网页使用同一张会话卡，审批没有直接关闭入口。 */
export function noticeCard({ key, title, question, session }: SubjectNotice, go: (path: string) => void, version?: string) {
  const kind = session ? t("agentSessionNotice") : key.startsWith("delivery:") ? t("checkDeliveryNotice") : t("reminder");
  const card = requestCard(t("needsYou"), "warn", kind, title, [
    question !== title && note(question),
    key.startsWith("card:approval:session:") && note(t("sessionReplyApproval")),
  ], [
    session && button(t("watchSource"), async () => go("remote/" + encodeURIComponent(session)), { small: true }),
    snoozeButton(key),
    ...dismissActions(key, version),
  ]);
  card.dataset.ref = key;
  return card;
}
