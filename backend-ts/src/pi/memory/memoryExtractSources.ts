import { redactSensitiveText } from "../../util/redact.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { todayAt } from "../contact/userSchedule.ts";
import { listStoredHandoffs } from "../../db/repositories/handoffs.ts";
import { makeDomainID } from "../../xuanwu/coreDomainContracts.ts";
import { MOBILE_HANDLED_ANNOTATION_SQL, MOBILE_HANDLED_PROPOSAL_SQL, notRejectionProposalSQL } from "./ruleLearnSources.ts";

type Material = { source: string; text: string };
export type ExtractMaterials = Record<"issues" | "corrections" | "decisions" | "own_sessions" | "owner_conversations", Material[]>;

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
  // ADR-XW-0102：今天你自己开的会话的总结（不是原始对话）。
  const own_sessions = db.sqlite.query<Material, [string, string]>(`
    select 'own_session:'||session_key as source,
      json_object('project',project_id,'headline',headline,'summary',summary,'status',status,'people',json(people_json)) as text
    from own_session_summaries where excluded=0 and headline<>'' and julianday(last_turn_at) between julianday(?) and julianday(?)
    order by last_turn_at desc limit 30
  `).all(from, to);
  const owner_conversations = db.sqlite.query<Material, [string, string]>(`
    select 'owner_conversation:'||id as source,
      json_object('project',project_id,'owner_text',owner_text,'reply_summary',reply_summary) as text
    from pi_memory_owner_turns where created_at between ? and ?
    order by created_at desc,id desc limit 40
  `).all(from, to);
  return { issues, corrections, decisions, own_sessions, owner_conversations };
}

/** Reply text supplies context only. The owner's explicit words are the evidence. */
export function recordOwnerMemoryTurn(db: RunnerDatabase, id: string, projectId: string,
  prompt: string, reply: string, now = new Date()): void {
  if (!/(?:以后|往后|一直|每次|默认|记住|偏好|长期|习惯|不用管|不用问|在另一个|from now on|always|prefer|remember)/i.test(prompt)) return;
  db.sqlite.run(`insert or ignore into pi_memory_owner_turns (id, project_id, owner_text, reply_summary, created_at)
    values (?, ?, ?, ?, ?)`, [id, projectId, redactSensitiveText(prompt).slice(0, 2000),
    redactSensitiveText(reply).slice(0, 400), now.toISOString()]);
}
