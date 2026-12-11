import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { getExternalEvent } from "../../db/repositories/externalEvents.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiAction } from "../../db/repositories/pi/actions.ts";
import { getSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import { buildIssueStartReactionEnvelope, enqueueSourcePluginSend } from "../../integrations/sourcePlugins/pluginOutbox.ts";
import { parseObject } from "../../util/json.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { effectiveTier } from "../inbox/effectiveInboxTier.ts";

/** 代主人贴表情前，用分拣提案的执行回执核实它确实建了这个 issue。 */
function originalEvidence(db: RunnerDatabase, issue: Issue): string[] {
  const origin = issue.source_excerpt.split("\n", 1)[0] ?? "";
  const skillId = /^skill_run:(\S+)$/.exec(origin)?.[1];
  const skill = skillId ? getPiAction(db, skillId) : null;
  const proposalId = skill ? cleanString(parseObject(skill.payload_json).proposal_id) : /^proposal:(\S+)$/.exec(origin)?.[1];
  const proposal = proposalId ? getActionProposal(db, proposalId) : null;
  if (proposal?.origin !== "inbox" || !proposal.source_item_ids.includes(issue.source_turn_id)) return [];
  const action = proposal.actions.find(action => {
    if (action.execution_status !== "completed") return false;
    if (!skillId) return action.type === "issue.create" && action.result?.id === issue.id;
    const issues = action.result?.issues;
    return action.type === "skill.run" && action.pi_action_id === skillId && Array.isArray(issues)
      && issues.some(item => objectValue(item).issue_id === issue.id);
  });
  if (action) return action.evidence_refs;
  if (!skillId && proposal.resolution === "edited" && hasEditedIssueCloseEvent(db, proposal.id, issue.id)) {
    return proposal.actions.find(item => item.type === "issue.create")?.evidence_refs ?? proposal.evidence_refs;
  }
  return [];
}

function hasEditedIssueCloseEvent(db: RunnerDatabase, proposalId: string, issueId: number): boolean {
  const rows = db.sqlite.query<{ payload_json: string }, [string]>(
    "select payload_json from pi_action_events where action_id=? and event_type='inbox.proposal_closed' and reason='edited'"
  ).all(`proposal:${proposalId}`);
  return rows.some(row => {
    const workId = cleanString(parseObject(row.payload_json).work_id);
    return workId === String(issueId) || workId === `xw:work:issues:${issueId}`;
  });
}

export function enqueueIssueStartReaction(db: RunnerDatabase, issueId: number) {
  const issue = getIssue(db, issueId);
  const chatId = Number(/^inbox_chat:(\d+)$/.exec(issue?.source_turn_id ?? "")?.[1]);
  if (!issue || !chatId || issue.status !== "in_progress") return;
  const chat = getInboxChat(db, chatId);
  if (chat?.source !== "dingtalk" || !getSourcePlugin(db, chat.source)?.enabled || effectiveTier(db, chat) === "excluded") return;
  const ids = originalEvidence(db, issue).map(ref => Number(/^external_event:(\d+)$/.exec(ref)?.[1]));
  const incoming = getInboxChatMessagesByIds(db, chatId, ids).filter(row => !row.is_self && row.origin !== "xuanwu_sent");
  // 多条证据取请求人最早那条；涉及多个发言人时，无法确定谁在派活。
  if (new Set(incoming.map(row => row.sender_key)).size !== 1) return;
  const first = incoming.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id - b.id)[0]!;
  if (!chat.tier_override && findInboxPerson(db, chat.source, first.sender_key)?.tier_override === "excluded") return;
  const event = getExternalEvent(db, first.id);
  if (!event?.external_id || event.source !== chat.source || objectValue(event.raw_json.hints).event_id_only === true) return;
  const envelope = buildIssueStartReactionEnvelope(issueId, event.id, chat.chat_key, event.external_id);
  return enqueueSourcePluginSend(db, envelope, { createdBy: "issue_start" });
}
