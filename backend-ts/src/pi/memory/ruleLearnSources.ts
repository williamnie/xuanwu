import type { RunnerDatabase } from "../../db/database.ts";
import { bt } from "../../i18n/text.ts";
export type RuleEvidence = { source: string; text: string; correction_key: string };

// 旧手机入口把「我已处理」同时写成驳回和一条照抄原结论的标注。两步夜间学习都要排除它们。
// 手机上批准、丢弃时也会照抄一条原结论标注，同样不是纠正。
export const MOBILE_HANDLED_PROPOSAL_SQL = `subject_ref glob 'proposal:*' and kind in ('reject','rejected','closed')
  and case when json_valid(detail_json) then
    json_extract(detail_json,'$.channel') is 'mobile' and json_extract(detail_json,'$.reason') is 'handled' else 0 end`;
export const MOBILE_HANDLED_ANNOTATION_SQL = `actor='user:mobile' and note in ('handled','approve','approve_always','reject')
  and expected_conclusion=predicted_conclusion`;

/** 用户自己处理了、草稿没用上、系统关掉的提案：不是纠正（ADR-XW-0103 第 4 节）。`subject` 是账本行的 subject_ref 列。 */
export const notRejectionProposalSQL = (subject: string) => `exists (select 1 from pi_action_proposals np
  where 'proposal:'||np.id=${subject} and np.resolution in ('handled_by_user','draft_unused','expired'))`;

/** Only corrections count, never approvals or extracted candidates themselves. */
export function ruleCorrections(db: RunnerDatabase, now: Date): RuleEvidence[] {
  return db.sqlite.query<RuleEvidence, [string, string]>(`select source,substr(text,1,2000) as text,correction_key from (
    select 'brain_event:'||b.id as source,
      b.created_at||' '||b.title||' '||b.detail_json||' project:'||b.project_id||' subject:'||b.subject_ref as text,
      b.created_at as at, coalesce((select 'triage:'||d.triage_run_id||':'||d.inbox_chat_id from inbox_decisions d
        where 'proposal:'||d.proposal_id=b.subject_ref and d.proposal_id<>'' limit 1),
        nullif(b.subject_ref,''),'brain_event:'||b.id) as correction_key
      from pi_brain_events b where b.origin='owner_decision' and b.kind in ('rejected','revised','reject')
        and not (${MOBILE_HANDLED_PROPOSAL_SQL}) and not ${notRejectionProposalSQL("b.subject_ref")}
    union all select 'triage_annotation:'||id,
      updated_at||' inbox_chat:'||inbox_chat_id||' project:'||expected_project||' '||expected_conclusion||' '||note,updated_at,
      'triage:'||triage_run_id||':'||inbox_chat_id from inbox_triage_annotations where not (${MOBILE_HANDLED_ANNOTATION_SQL})
    union all select 'tell_event:'||id,created_at||' '||payload_json,created_at,'tell_event:'||id
      from pi_action_events where event_type='tell.applied'
    union all select 'issue_review:'||e.id, e.created_at||' 用户验收任务时提出：'||coalesce(json_extract(e.payload,'$.feedback'),json_extract(e.payload,'$.comment'))||' 任务：'||i.title||' project:'||i.project_id,
      e.created_at,'issue:'||i.id from issue_events e join issues i on i.id=e.issue_id
      where e.type in ('issue.human_revision_requested.v1','issue.human_review_answered.v1') and json_valid(e.payload)
        and trim(coalesce(json_extract(e.payload,'$.feedback'),json_extract(e.payload,'$.comment'),''))<>''
  ) where julianday(at) between julianday(?) and julianday(?) order by at desc,source desc limit 350`)
    .all(new Date(+now - 7 * 86400000).toISOString(), now.toISOString());
}
export function ruleScopeExists(db: RunnerDatabase, scope: string, id: string): boolean {
  if (scope === "global") return id === "runner";
  if (!id) return false;
  if (scope === "project") return !!db.sqlite.query("select 1 from projects where id=?").get(id);
  if (scope === "inbox_chat") return /^\d+$/.test(id) && !!db.sqlite.query("select 1 from inbox_chats where id=?").get(Number(id));
  if (scope === "person") return !!db.sqlite.query(`select 1 from external_events where source||':'||sender_key=?
    union all select 1 from inbox_people where source||':'||person_key=? limit 1`).get(id, id);
  return false;
}

export function ruleScopeLabel(db: RunnerDatabase, scope: string, id: string): string {
  if (scope === "global") return bt("b.pi.memory.ruleLearnSources.1");
  if (scope === "project") return bt("b.pi.memory.ruleLearnSources.2", { value: db.sqlite.query<{ name: string }, [string]>("select name from projects where id=?").get(id)?.name || id });
  if (scope === "inbox_chat") return bt("b.pi.memory.ruleLearnSources.3", { value: db.sqlite.query<{ label: string }, [string]>("select label from inbox_chats where id=?").get(id)?.label || id });
  const person = db.sqlite.query<{ display_name: string }, [string]>("select display_name from inbox_people where source||':'||person_key=?").get(id);
  return bt("b.pi.memory.ruleLearnSources.4", { value: person?.display_name || id });
}
