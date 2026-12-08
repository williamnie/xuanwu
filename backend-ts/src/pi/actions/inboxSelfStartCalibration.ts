import type { RunnerDatabase } from "../../db/database.ts";

type Outcome = "approved" | "edited" | "rejected" | "draft_unused";
export type SelfStartCalibration = { scores: number[]; outcomes: Outcome[]; approved_rate: number; eligible: boolean };

export function readSelfStartCalibration(db: RunnerDatabase, source: string, chatId: number, actionType: string, threshold = 10, approvingProposalId = ""): SelfStartCalibration {
  const rows = db.sqlite.query<{ score: number; outcome: Outcome }, [string, string, string, string, number, string, string]>(`
    select json_extract(a.value, '$.payload.self_start.score') score,
      case
        when (p.status = 'approved' or p.id = ?) and (json_extract(a.value, '$.payload.self_start_edited') = 1
          or exists (select 1 from app_card_state state where state.revised_by_user = 1
            and (state.id = 'proposal:' || p.id or state.id in
              (select 'inbox:' || d.id from inbox_decisions d where d.proposal_id = p.id)))) then 'edited'
        when (p.status = 'approved' or p.id = ?) then 'approved'
        when p.resolution in ('draft_unused','edited') then p.resolution
        else 'rejected'
      end outcome
    from pi_action_proposals p, json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
    where p.origin = 'inbox' and (p.status in ('approved','rejected') or (p.status = 'proposed' and p.id = ?)) and p.resolution not in ('expired','handled_by_user')
      and p.approved_by not in ('inbox_autonomy','system') and p.decided_by <> 'system'
      and json_extract(a.value, '$.payload.source') = ?
      and json_extract(a.value, '$.payload.inbox_chat_id') = ?
      and json_extract(a.value, '$.payload.self_start.action_type') = ?
      and json_type(a.value, '$.payload.self_start.score') in ('integer','real')
    order by (p.id = ?) desc, p.updated_at desc, p.id desc limit 10
  `).all(approvingProposalId, approvingProposalId, approvingProposalId, source, chatId, actionType, approvingProposalId);
  const approvals = rows.filter((row) => row.outcome === "approved").length;
  const recent = rows.slice(0, threshold);
  return { scores: rows.map((row) => row.score), outcomes: rows.map((row) => row.outcome),
    approved_rate: rows.length ? approvals / rows.length : 0,
    eligible: recent.length === threshold && recent.every((row) => row.outcome === "approved" && row.score >= 80) };
}
