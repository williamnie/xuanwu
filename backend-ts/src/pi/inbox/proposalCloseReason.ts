/**
 * 用户关掉一条 Inbox 提案（提醒 / triage issue）时说明的原因。
 *
 * - `handled`（我已经处理了）、`edited`（改了再建）不是驳回：不清零连续批准、不把 auto 规则改回 ask。
 * - `ignore`（不用管）、`todo`（该当待办）、`other`（写一句）是驳回，计入放权统计。
 * - 原因能对应到期望结论时，写一条分拣标注（与分拣调试"判断错了"同一张表），作为以后评测 / 微调的标注集。
 *   `edited` 只在项目被改掉时写（结论对、项目错）；`handled`、`other` 不写结论标注，原因记在审计里。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getInboxDecisionByProposal } from "../../db/repositories/inbox/inboxDecisions.ts";
import {
  ANNOTATION_NOTE_MAX_CHARS, upsertInboxTriageAnnotation, type AnnotationConclusion
} from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";
import { recordProposalCorrectionPreference } from "../feedback/behaviorFeedback.ts";
import { enqueueIssueStartReaction } from "../issues/issueStartReaction.ts";

export const PROPOSAL_CLOSE_REASONS = ["handled", "edited", "ignore", "todo", "other"] as const;
export type ProposalCloseReason = typeof PROPOSAL_CLOSE_REASONS[number];

const NEUTRAL: ReadonlySet<ProposalCloseReason> = new Set(["handled", "edited"]);
const EXPECTED: Partial<Record<ProposalCloseReason, AnnotationConclusion>> = { ignore: "ignore", todo: "todo", edited: "triage_issue" };

export type ProposalClose = { code: ProposalCloseReason; note: string; project_id: string; work_id: string };

/** 解析请求体里的 `reason_code` / `note` / `project_id` / `work_id`（改了再建时新建的任务）；没给 reason_code 返回 null（旧调用方照常驳回）。 */
export function parseProposalClose(body: Record<string, unknown>): ProposalClose | null {
  const code = cleanString(body.reason_code);
  if (code === "") return null;
  if (!(PROPOSAL_CLOSE_REASONS as readonly string[]).includes(code)) {
    throw new Error(bt("b.pi.inbox.proposalCloseReason.1", { value: PROPOSAL_CLOSE_REASONS.join(" / ") }));
  }
  const note = cleanString(body.note).slice(0, ANNOTATION_NOTE_MAX_CHARS);
  if (code === "other" && note === "") throw new Error(bt("b.pi.inbox.proposalCloseReason.2"));
  const workId = typeof body.work_id === "number" ? String(body.work_id) : cleanString(body.work_id);
  return { code: code as ProposalCloseReason, note, project_id: cleanString(body.project_id), work_id: workId.slice(0, 200) };
}

/** 不算驳回：不进放权统计，待办记为已办。 */
export function isNeutralClose(close: ProposalClose | null): boolean {
  return close !== null && NEUTRAL.has(close.code);
}

/** 写进提案 decision_reason 的机器可读原因。 */
export function closeDecisionReason(close: ProposalClose): string {
  return close.note === "" ? `user_${close.code}` : `user_${close.code}: ${redactSensitiveText(close.note)}`;
}

/** 记审计事件，能对应期望结论时写分拣标注。返回是否写了标注。 */
export function recordProposalClose(db: RunnerDatabase, proposal: ActionProposalRecord, close: ProposalClose, actor: string, now = new Date()): boolean {
  const decision = getInboxDecisionByProposal(db, proposal.id);
  createPiActionEvent(db, {
    action_id: `proposal:${proposal.id}`, actor, event_type: "inbox.proposal_closed",
    reason: close.code, payload_json: JSON.stringify({
      proposal_id: proposal.id, reason_code: close.code, note: redactSensitiveText(close.note),
      project_id: close.project_id, work_id: close.work_id, triage_run_id: decision?.triage_run_id ?? 0,
      predicted_conclusion: decision?.conclusion ?? "", predicted_project: decision?.project_id ?? ""
    })
  });
  if (close.code !== "handled") {
    recordProposalCorrectionPreference(db, { proposal, close, decision, actor, now });
  }
  if (close.code === "edited") {
    linkEditedIssueOrigin(db, proposal, close.work_id);
  }
  const expected = EXPECTED[close.code];
  if (!decision || !expected) return false;
  if (close.code === "edited" && (close.project_id === "" || close.project_id === decision.project_id)) return false;
  upsertInboxTriageAnnotation(db, {
    triage_run_id: decision.triage_run_id, inbox_chat_id: decision.inbox_chat_id,
    expected_conclusion: expected, expected_project: close.code === "edited" ? close.project_id : "",
    note: redactSensitiveText(close.note), predicted_conclusion: decision.conclusion,
    event_ids: decision.event_ids, actor
  }, now);
  return true;
}

/** 网页「选项目并创建 / 编辑再建」走 Work Board 建单，这里把原分拣来源补挂回新 issue，确保开工贴表情等链路不断。 */
function linkEditedIssueOrigin(db: RunnerDatabase, proposal: ActionProposalRecord, workId: string): void {
  const issueId = parseEditedIssueId(workId);
  const chatRef = proposal.source_item_ids.find((item) => /^inbox_chat:\d+$/.test(item));
  if (!issueId || !chatRef) return;
  const excerpt = [`proposal:${proposal.id}`, ...proposal.evidence_refs].join("\n");
  db.sqlite.run(
    "update issues set source_turn_id=?, source_excerpt=? where id=? and source_turn_id='' and source_excerpt=''",
    [chatRef, excerpt, issueId]
  );
  // 网页建单默认入队，若在关提案前已抢先开工，这里补发一次（内部幂等去重）。
  enqueueIssueStartReaction(db, issueId);
}

function parseEditedIssueId(workId: string): number {
  const matched = /^(?:xw:work:issues:)?(\d+)$/.exec(workId.trim());
  const id = matched ? Number(matched[1]) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}
