/**
 * TD-6 3.2：等用户决定的事项 = 待批的 PI 动作（`pi_actions.status = pending`）+ 待批的提案
 * （`pi_action_proposals.status = proposed`，含 Inbox 提案与回复草稿）。
 * 引用格式与 Attention 决策一致：`pi_action:<id>`、`proposal:<id>`。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal, listActionProposals, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { getPiAction, listPiActions, type PiAction } from "../../db/repositories/pi/actions.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { SKILL_CANDIDATE_ACTION, skillCandidateTitle } from "../../skills/business/skillCandidates.ts";
import { bt } from "../../i18n/text.ts";

export type PendingDecision = {
  ref: string;
  kind: "proposal" | "pi_action";
  id: string;
  action_types: string[];
  summary: string;
  created_at: string;
  issue_id: number;
  project_id: string;
};

const ACTION_LABELS = (): Record<string, string> => ({
  "message.reply_send": bt("b.pi.contact.pendingDecisions.1"),
  "message.reply_draft": bt("b.pi.contact.pendingDecisions.2"),
  "reminder.create": bt("b.pi.contact.pendingDecisions.3"),
  "issue.create": bt("b.pi.contact.pendingDecisions.4"),
  "issue.enqueue": bt("b.pi.contact.pendingDecisions.5"),
  "calendar.create": bt("b.pi.contact.pendingDecisions.6"),
  "calendar.update": bt("b.pi.contact.pendingDecisions.7"),
  "memory.create": bt("b.pi.contact.pendingDecisions.8"),
  "mcp.tool.call": bt("b.pi.contact.pendingDecisions.9"),
  "assistant.tool.call": bt("b.pi.contact.pendingDecisions.10"),
  [SKILL_CANDIDATE_ACTION]: bt("b.pi.contact.pendingDecisions.11")
});

export function listPendingDecisions(db: RunnerDatabase): PendingDecision[] {
  const proposals = listActionProposals(db, { status: "proposed" }).map(fromProposal);
  const actions = listPiActions(db, { status: "pending" }).map(fromAction);
  return [...proposals, ...actions].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.ref.localeCompare(b.ref));
}

/** 事项仍在等用户决定时返回它，已处理（或不存在）返回 null。 */
export function getPendingDecision(db: RunnerDatabase, ref: string): PendingDecision | null {
  const parsed = parseDecisionRef(ref);
  if (!parsed) return null;
  if (parsed.kind === "proposal") {
    const proposal = getActionProposal(db, parsed.id);
    return proposal?.status === "proposed" ? fromProposal(proposal) : null;
  }
  const action = getPiAction(db, parsed.id);
  return action?.status === "pending" ? fromAction(action) : null;
}

/** 不管状态，取事项的一句话描述（回执用）。 */
export function describeDecision(db: RunnerDatabase, ref: string): string {
  const parsed = parseDecisionRef(ref);
  if (!parsed) return "";
  if (parsed.kind === "proposal") {
    const proposal = getActionProposal(db, parsed.id);
    return proposal ? fromProposal(proposal).summary : "";
  }
  const action = getPiAction(db, parsed.id);
  return action ? fromAction(action).summary : "";
}

export function parseDecisionRef(ref: string): { kind: "proposal" | "pi_action"; id: string } | null {
  const match = /^(proposal|pi_action):(.+)$/.exec(cleanString(ref));
  return match ? { kind: match[1] as "proposal" | "pi_action", id: match[2]! } : null;
}

export function actionLabel(actionType: string): string {
  return ACTION_LABELS()[actionType] ?? actionType;
}

function fromProposal(proposal: ActionProposalRecord): PendingDecision {
  const types = proposal.actions.map((action) => action.type);
  const label = [...new Set(types.map(actionLabel))].join("、");
  // 候选技能只报短名：摘要里的技能 id 和整段触发描述留给卡片正文。
  const skill = types.length === 1 && types[0] === SKILL_CANDIDATE_ACTION ? skillCandidateTitle(proposal.actions[0]!.payload ?? {}) : "";
  const summary = skill || oneLine(proposal.summary) || label || bt("b.pi.contact.pendingDecisions.12");
  return {
    ref: `proposal:${proposal.id}`,
    kind: "proposal",
    id: proposal.id,
    action_types: types,
    summary: label && !summary.startsWith(label) ? bt("b.pi.contact.pendingDecisions.13", { label, summary }) : summary,
    created_at: proposal.created_at,
    issue_id: 0,
    project_id: ""
  };
}

function fromAction(action: PiAction): PendingDecision {
  const label = actionLabel(action.action_type);
  const detail = oneLine(action.rationale) || toolName(action.payload_json);
  return {
    ref: `pi_action:${action.id}`,
    kind: "pi_action",
    id: action.id,
    action_types: [action.action_type],
    summary: [action.issue_id > 0 ? `#${action.issue_id}` : "", detail ? bt("b.pi.contact.pendingDecisions.14", { label, detail }) : label].filter(Boolean).join(" "),
    created_at: action.created_at,
    issue_id: action.issue_id,
    project_id: action.project_id
  };
}

function toolName(payloadJSON: string): string {
  try {
    const payload = JSON.parse(payloadJSON || "{}") as Record<string, unknown>;
    return cleanString(payload.tool_name) || cleanString(payload.capability_id);
  } catch { return ""; }
}

function oneLine(value: string): string {
  const text = redactSensitiveText(cleanString(value)).replace(/\s+/g, " ").trim();
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}
