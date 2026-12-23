import { summarizeAgentReply } from "../../app/agentSessionSummary.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { appendMatterEvent, findLink, getMatter, matterForEntity } from "./matterStore.ts";

export function recordMatterOwnerProgress(db: RunnerDatabase, sessionKey: string, turnKey: string, reply: string, finishedAt: string): void {
  const time = new Date(finishedAt);
  if (!Number.isFinite(time.getTime())) return;
  const text = redactSensitiveText(summarizeAgentReply(reply)).slice(0, 300);
  if (!text) return;
  const split = sessionKey.indexOf(":");
  if (split < 1) return;
  const provider = sessionKey.slice(0, split);
  const nativeId = sessionKey.slice(split + 1);
  const directLink = findLink(db, "own_session", sessionKey) ?? findLink(db, "agent_session", sessionKey);
  if (directLink) {
    const age = time.getTime() - Date.parse(directLink.created_at);
    if (!(age >= 0 && age <= 86_400_000)) return;
  }
  const direct = matterForEntity(db, "own_session", sessionKey) ?? matterForEntity(db, "agent_session", sessionKey);
  const linked = db.sqlite.query<{ matter_id: number }, [string, string, string, string]>(`
    select distinct l.matter_id from matter_links l
    join issues i on l.entity_id = cast(i.id as text)
    join matters m on m.id = l.matter_id
    where l.entity_type = 'issue' and m.merged_into = 0 and m.status not in ('done','dropped')
      and i.status not in ('done','cancelled')
      and ((? = 'codex' and i.codex_thread_id = ?) or exists (
        select 1 from issue_runs r where r.issue_id = i.id and r.provider = ? and r.provider_session_id = ?
      ))
    limit 2
  `).all(provider, nativeId, provider, nativeId);
  const id = direct ?? (linked.length === 1 ? linked[0]!.matter_id : null);
  const matter = id === null ? null : getMatter(db, id);
  if (!matter || matter.status === "done" || matter.status === "dropped") return;
  appendMatterEvent(db, {
    matterId: matter.id, kind: "owner_progress", dedupeKey: `owner_progress:${sessionKey}:${turnKey}`,
    payload: { text, session_key: sessionKey, turn_key: turnKey }, now: time
  });
}

export function recordMatterOwnerReply(db: RunnerDatabase, proposalId: string, content: string, repliedAt: string): void {
  const matterId = matterForEntity(db, "pi_action_proposal", proposalId);
  const time = new Date(repliedAt);
  const text = redactSensitiveText(content).trim().slice(0, 300);
  if (matterId === null || !text || !Number.isFinite(time.getTime())) return;
  appendMatterEvent(db, {
    matterId, kind: "owner_replied", dedupeKey: `owner_replied:${proposalId}:${repliedAt}`,
    payload: { text, sent: true, entity_type: "pi_action_proposal", entity_id: proposalId }, now: time
  });
}
