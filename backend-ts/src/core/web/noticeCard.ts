import { button, note, requestCard } from "./dom.ts";
import { t } from "./i18n.ts";
import { canCorrectSession, sessionCorrectionActions } from "./sessionCorrection.ts";
import { dismissActions, snoozeButton } from "./snooze.ts";
import type { SubjectNotice } from "./subjectNotices.ts";

/** 桌面和网页使用同一张会话卡，正式审批没有直接关闭或纠正入口。 */
export function noticeCard({ key, title, question, session }: SubjectNotice, go: (path: string) => void, version?: string) {
  const kind = session ? t("agentSessionNotice") : key.startsWith("delivery:") ? t("checkDeliveryNotice") : t("reminder");
  const isApproval = key.startsWith("card:approval:");
  const correctable = canCorrectSession({ key, session }, version);
  const actions = [
    session && button(t("watchSource"), async () => go("remote/" + encodeURIComponent(session)), { small: true }),
    ...(correctable && version ? sessionCorrectionActions(key, version) : []),
    snoozeButton(key),
    ...(!session && !isApproval ? dismissActions(key, version) : []),
  ];
  const card = requestCard(t("needsYou"), "warn", kind, title, [
    question !== title && note(question),
    key.startsWith("card:approval:session:") && note(t("sessionReplyApproval")),
  ], actions);
  card.dataset.ref = key;
  return card;
}
