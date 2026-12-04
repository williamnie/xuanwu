import type { RunnerDatabase } from "../../db/database.ts";
import { todayAt } from "../contact/userSchedule.ts";
import { listStoredHandoffs } from "../../db/repositories/handoffs.ts";
import { makeDomainID } from "../../xuanwu/coreDomainContracts.ts";
import { MOBILE_HANDLED_ANNOTATION_SQL, MOBILE_HANDLED_PROPOSAL_SQL, notRejectionProposalSQL } from "./ruleLearnSources.ts";

type Material = { source: string; text: string };
export type ExtractMaterials = Record<"issues" | "corrections" | "decisions" | "imports" | "own_sessions", Material[]>;

/** All windows use the user's local midnight, including DST days. */
export function collectExtractMaterials(db: RunnerDatabase, now: Date, timezone: string): ExtractMaterials {
  const from = todayAt(now, timezone, "00:00").toISOString();
  const to = now.toISOString();
  const issues = db.sqlite.query<{ id: number; title: string; project_id: string }, [string, string]>(`
    select id,title,project_id from issues where status='done'
    and julianday(updated_at) between julianday(?) and julianday(?) order by updated_at desc,id desc limit 30
  `).all(from, to).map(issue => {
    const handoff = listStoredHandoffs(db, { work_id: makeDomainID("work", "issues", String(issue.id)), limit: 1 }).items[0];
    return { source: `issue:${issue.id}`, text: JSON.stringify({ title: issue.title, project: issue.project_id, summary: handoff?.handoff.summary ?? "" }) };
  });
  const corrections = db.sqlite.query<{ source: string; text: string }, [string, string]>(`
    select source,text from (
      select 'brain_event:'||id as source,title||' '||detail_json as text,created_at as at
      from pi_brain_events where origin='owner_decision' and not (${MOBILE_HANDLED_PROPOSAL_SQL})
        and not ${notRejectionProposalSQL("pi_brain_events.subject_ref")}
      union all
      select 'triage_annotation:'||id,expected_conclusion||' '||expected_project||' '||note,updated_at
      from inbox_triage_annotations where not (${MOBILE_HANDLED_ANNOTATION_SQL})
      union all
      select 'tell_event:'||id,payload_json,created_at from pi_action_events where event_type='tell.applied'
    ) where julianday(at) between julianday(?) and julianday(?) order by at desc,source desc limit 50
  `).all(from, to);
  const decisions = db.sqlite.query<Material, [string, string]>(`
    select 'inbox_decision:'||id as source,conclusion||' '||reason as text from inbox_decisions
    where julianday(created_at) between julianday(?) and julianday(?) order by created_at desc,id desc limit 100
  `).all(from, to);
  const imports = db.sqlite.query<Material, [string, string]>(`
    select 'memory:'||id as source,content as text from pi_memory_items
    where source_type='agent_memory_import' and disabled=0
      and exists(select 1 from pi_memory_import_candidates c where c.id=cast(source_id as integer) and c.origin='claude_code')
      and julianday(created_at) between julianday(?) and julianday(?)
    order by created_at desc,id desc limit 100
  `).all(todayAt(now, timezone, "23:00").toISOString(), to);
  // ADR-XW-0102：今天你自己开的会话的总结（不是原始对话）。
  const own_sessions = db.sqlite.query<Material, [string, string]>(`
    select 'own_session:'||session_key as source,
      json_object('project',project_id,'headline',headline,'summary',summary,'status',status,'people',json(people_json)) as text
    from own_session_summaries where excluded=0 and headline<>'' and julianday(last_turn_at) between julianday(?) and julianday(?)
    order by last_turn_at desc limit 30
  `).all(from, to);
  return { issues, corrections, decisions, imports, own_sessions };
}
