/**
 * TD-1 7.4 第 3 条的证据：用户本人确认过"这个会话的活归某个项目"的次数。
 *
 * 一次确认 = 本会话分拣产生的 `issue.create` 提案被用户批准（不是 `inbox_autonomy` 等系统身份放行的），
 * 且 issue 确实建成了。按 issue 实际建在的项目分组：用户批准前改了项目，以改后的为准。
 *
 * 从 `inbox_decisions` 按会话取提案（走 idx_inbox_decisions_chat），再按主键连提案表；不调模型。
 */
import type { RunnerDatabase } from "../../database.ts";
import { getIssue } from "../issues.ts";
import { mapActionProposal } from "../pi/actionProposals.ts";
import { cleanString } from "../../../util/values.ts";

export type ProjectConfirmation = { project_id: string; count: number; proposal_ids: string[]; event_ids: number[] };

/** 系统身份：自动放行、分拣、Gate 等。空串（没记操作人）也不算用户。 */
const SYSTEM_ACTOR = /^(inbox_[a-z_]+|autonomy|system|pi|gate|source_policy|triage)(:|$)/i;

export function isUserApprover(actor: string): boolean {
  const value = cleanString(actor);
  return value !== "" && !SYSTEM_ACTOR.test(value);
}

/** 本会话的用户确认，按次数多到少（同数按项目 id）。 */
export function listUserProjectConfirmations(db: RunnerDatabase, chatId: number): ProjectConfirmation[] {
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return [];
  const rows = db.sqlite.query<Record<string, unknown>, [number]>(
    `select p.* from pi_action_proposals p
      where p.id in (select proposal_id from inbox_decisions where inbox_chat_id=? and proposal_id<>'')
        and p.origin='inbox' and p.status='approved'`
  ).all(chatId);
  const byProject = new Map<string, ProjectConfirmation>();
  for (const proposal of rows.map(mapActionProposal)) {
    if (!proposal.source_item_ids.includes(`inbox_chat:${chatId}`) || !isUserApprover(proposal.approved_by)) continue;
    const projects = new Set(proposal.actions.flatMap((action) => {
      if (action.type !== "issue.create" || action.execution_status !== "completed") return [];
      // 旧版 App 把修改卡片后的自动执行也记为 user:mobile，以最终动作的放权审计区分。
      if (proposal.approved_by === "user:mobile" && action.pi_action_id && db.sqlite.query(
        "select 1 from pi_action_events where action_id=? and event_type='inbox.autonomy_auto_executed' limit 1"
      ).get(action.pi_action_id)) return [];
      const issueId = Number(action.result?.id ?? 0);
      if (!Number.isSafeInteger(issueId) || issueId <= 0) return [];
      const projectId = getIssue(db, issueId)?.project_id || cleanString(action.payload.project_id);
      return projectId ? [projectId] : [];
    }));
    for (const projectId of projects) {
      const entry = byProject.get(projectId) ?? { project_id: projectId, count: 0, proposal_ids: [], event_ids: [] };
      entry.count += 1;
      entry.proposal_ids.push(proposal.id);
      for (const ref of proposal.evidence_refs) {
        const id = Number(/^external_event:(\d+)$/.exec(ref)?.[1] ?? 0);
        if (id > 0 && !entry.event_ids.includes(id)) entry.event_ids.push(id);
      }
      byProject.set(projectId, entry);
    }
  }
  return [...byProject.values()].sort((a, b) => b.count - a.count || a.project_id.localeCompare(b.project_id));
}
