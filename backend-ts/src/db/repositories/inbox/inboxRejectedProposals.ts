import type { RunnerDatabase } from "../../database.ts";

/**
 * 某会话里被用户本人驳回的 Inbox 提案（分拣上下文的「用户纠正」块用），只读。
 *
 * - 系统驳回不算：`inbox_` 开头的系统身份（放权引擎 `inbox_autonomy` 按规则拒绝、本人已回复作废草稿 `inbox_self_reply`）、
 *   `system`，以及没记操作人的；
 * - 「我已经处理了」「改了再建」（decision_reason 为 `user_handled` / `user_edited` 开头）不是驳回，也不算；
 * - 一个提案只取产生它的最新一条结论，按驳回时间新到旧。
 */
export type InboxRejectedProposalRow = {
  proposal_id: string;
  summary: string;
  decision_reason: string;
  decided_by: string;
  rejected_at: string;
  triage_run_id: number;
  conclusion: string;
  purpose: string;
  reason: string;
};

export function listInboxChatUserRejectedProposals(db: RunnerDatabase, inboxChatId: number, limit: number): InboxRejectedProposalRow[] {
  const rows = db.sqlite.query<Record<string, unknown>, [number, number]>(
    `select p.id as proposal_id, p.summary, p.decision_reason, p.decided_by, p.updated_at as rejected_at,
       d.triage_run_id, d.conclusion, d.purpose, d.reason
     from inbox_decisions d join pi_action_proposals p on p.id=d.proposal_id
     where d.inbox_chat_id=? and d.proposal_id<>'' and p.status='rejected'
       and d.id=(select max(x.id) from inbox_decisions x where x.proposal_id=p.id)
       and p.decided_by<>'' and p.decided_by<>'system' and p.decided_by not glob 'inbox_*'
       and p.decision_reason not glob 'user_handled*' and p.decision_reason not glob 'user_edited*'
     order by p.updated_at desc, p.id desc limit ?`
  ).all(inboxChatId, Math.max(0, Math.floor(limit)));
  return rows.map((row) => ({
    proposal_id: String(row.proposal_id),
    summary: String(row.summary ?? ""),
    decision_reason: String(row.decision_reason ?? ""),
    decided_by: String(row.decided_by ?? ""),
    rejected_at: String(row.rejected_at ?? ""),
    triage_run_id: Number(row.triage_run_id),
    conclusion: String(row.conclusion ?? ""),
    purpose: String(row.purpose ?? ""),
    reason: String(row.reason ?? "")
  }));
}
