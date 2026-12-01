import type { RunnerDatabase } from "../db/database.ts";
import { hasAppPushRecipient } from "../app/appPushRecipients.ts";
import { deliverAppContactMessage } from "../pi/contact/appContactDelivery.ts";
import { bt } from "../i18n/text.ts";

/**
 * 找你决定、授权、找人的通知（pi_needs_user、pi_action_pending、approval_requested）只走 App（2026-11-25 用户定，修订 ADR-0099 §2.5「飞书兜底」）。
 * 以前按「App 最近 90 秒在不在前台」决定飞书发不发，结果同一类事有时在 App、有时在飞书。
 * 现在：有能收推送的 App 设备时，IM 一律不发；App 已有对应卡片就靠卡片推送，没有卡片就写一条玄武消息进 App。
 * 没有 App 设备时照旧走 IM。
 */
const APP_PRIMARY_KINDS = new Set(["pi_needs_user", "pi_action_pending", "approval_requested"]);
/** App 首页一定有对应卡片（电脑上的 agent 等授权 → 授权卡），不再另写消息。 */
const APP_CARD_KINDS = new Set(["approval_requested"]);

export type AppPrimaryInput = {
  content: string;
  idempotencyKey: string;
  issueID: number;
  kind: string;
  now: Date;
  projectID: string;
  requiresUser: boolean;
  severity: string;
  sourceEventID: string;
  subjects: string[];
  summary: string;
};

export type AppPrimaryDecision = { error: "app_primary" | "app_primary_contact" } | null;

export function appPrimaryDecision(db: RunnerDatabase, channel: string, input: AppPrimaryInput): AppPrimaryDecision {
  if (channel === "app" || channel === "runner_ui") return null;
  // 只认明确的「找你」类型；提醒、日报、发布通知等有用户自选路由的照旧。
  if (!APP_PRIMARY_KINDS.has(input.kind)) return null;
  if (!hasAppPushRecipient(db)) return null;
  if (APP_CARD_KINDS.has(input.kind) || input.subjects.length > 0 || openHumanReview(db, input.issueID)) return { error: "app_primary" };
  deliverAppContactMessage(db, {
    idempotencyKey: `app-primary:${input.idempotencyKey}`,
    issueID: input.issueID,
    now: input.now,
    projectID: input.projectID,
    sourceEventID: input.sourceEventID,
    sourceKind: input.kind,
    summary: input.summary,
    text: input.issueID > 0 && !input.content.includes(`#${input.issueID}`) ? bt("b.notifications.appPrimaryRouting.1", { issueID: input.issueID, content: input.content }) : input.content,
    urgent: input.severity === "urgent"
  });
  return { error: "app_primary_contact" };
}

/** App 首页「要你定 · 验收」卡来自仍 open 的人工审核请求。 */
function openHumanReview(db: RunnerDatabase, issueID: number): boolean {
  if (issueID <= 0) return false;
  const row = db.sqlite.query<{ type: string }, [number]>(`select type from issue_events where issue_id=?
    and type in ('issue.human_review_requested.v1','issue.human_review_answered.v1','issue.human_review_superseded.v1','issue.human_revision_requested.v1')
    order by id desc limit 1`).get(issueID);
  return row?.type === "issue.human_review_requested.v1";
}
