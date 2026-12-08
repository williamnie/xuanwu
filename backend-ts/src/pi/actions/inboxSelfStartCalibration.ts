import type { RunnerDatabase } from "../../db/database.ts";

type Outcome = "approved" | "edited" | "rejected" | "handled_by_user" | "draft_unused";
export type SelfStartCalibration = { scores: number[]; outcomes: Outcome[]; approved_rate: number; eligible: boolean };

export function readSelfStartCalibration(db: RunnerDatabase, source: string, chatId: number, actionType: string): SelfStartCalibration {
  const rows = db.sqlite.query<{ score: number; outcome: Outcome }, [string, number, string]>(`
    select json_extract(a.value, '$.payload.self_start.score') score,
      case
        when p.status = 'approved' and (json_extract(a.value, '$.payload.self_start_edited') = 1
          or exists (select 1 from app_card_state state where state.revised_by_user = 1
            and (state.id = 'proposal:' || p.id or state.id in
              (select 'inbox:' || d.id from inbox_decisions d where d.proposal_id = p.id)))) then 'edited'
        when p.status = 'approved' then 'approved'
        when p.resolution in ('handled_by_user','draft_unused','edited') then p.resolution
        else 'rejected'
      end outcome
    from pi_action_proposals p, json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
    where p.origin = 'inbox' and p.status in ('approved','rejected') and p.resolution <> 'expired'
      and p.approved_by not in ('inbox_autonomy','system') and p.decided_by <> 'system'
      and json_extract(a.value, '$.payload.source') = ?
      and json_extract(a.value, '$.payload.inbox_chat_id') = ?
      and json_extract(a.value, '$.payload.self_start.action_type') = ?
      and json_type(a.value, '$.payload.self_start.score') in ('integer','real')
    order by p.updated_at desc, p.id desc limit 10
  `).all(source, chatId, actionType);
  const approvals = rows.filter((row) => row.outcome === "approved").length;
  return { scores: rows.map((row) => row.score), outcomes: rows.map((row) => row.outcome),
    approved_rate: rows.length ? approvals / rows.length : 0,
    eligible: rows.length === 10 && approvals === 10 && rows.every((row) => row.score >= 80) };
}
