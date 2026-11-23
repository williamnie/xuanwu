/**
 * ADR-XW-0102 §4.3：分拣发现这件事和你自己在做的某个会话有关时，不直接建单或起草，先问你。
 *
 * 卡片带着原结论（建 issue / 回复草稿 / 技能执行）。你选：
 * - continue 接着做：把对方原话发进那个会话（续聊，ADR-0099 §2.11）；发不了就退回按原结论处理；
 * - new_issue 另开：按原结论处理，建 issue 时直接建好（你已经点过头了）；
 * - done 已经做完了：始终可选（分拣认为已做完时排第一），什么也不建；
 * - not_related 不是这个：按原结论处理，并记一条纠正，以后同类判断更谨慎。
 * 这张卡不进放权规则，始终问。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { createDecisionProposal } from "../inbox/triageApplyWrites.ts";
import { choicesFor, continuationText, readOwnSessionLink, requestTitle, type OwnSessionLink, type OwnSessionLinkChoice } from "./ownSessionLinkItem.ts";
export { OWN_SESSION_LINK_INTENT, OWN_SESSION_LINK_CHOICES, choicesFor, createOwnSessionLinkItem, notRelatedLinkCorrections, ownSessionLinkCard, ownSessionLinkMessage, readOwnSessionLink, type OwnSessionLink, type OwnSessionLinkChoice } from "./ownSessionLinkItem.ts";
import { redactSensitiveText } from "../../util/redact.ts";

export type OwnSessionLinkDeps = {
  /** 续聊：把话发进原会话。发不了时抛错，错误信息会告诉用户。 */
  send: (sessionKey: string, text: string, clientMessageId: string) => Promise<unknown>;
  /** 批准并执行一个提案（建 issue 用）。 */
  approveProposal: (proposalId: string, actor: string) => Promise<void>;
};

export type OwnSessionLinkResult = { id: number; choice: OwnSessionLinkChoice; proposal_id: string; fallback_reason: string };

export async function respondOwnSessionLink(
  db: RunnerDatabase, deps: OwnSessionLinkDeps, id: number, choice: string, actor: string, now = new Date()
): Promise<OwnSessionLinkResult> {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new OwnSessionLinkError(403, "user required");
  const current = readOwnSessionLink(db, id);
  if (!current) throw new OwnSessionLinkError(404, "这张卡不存在");
  if (current.status !== "new") throw new OwnSessionLinkError(409, "这张卡已经处理过了");
  const { link } = current;
  if (!choicesFor(link).some(item => item.id === choice)) throw new OwnSessionLinkError(400, "请选一个处理方式");
  const picked = choice as OwnSessionLinkChoice;
  let proposalId = "";
  let fallback = "";
  if (picked === "continue") {
    try {
      await deps.send(link.session_key, continuationText(db, link), `own-session-link-${id}`);
    } catch (error) {
      fallback = error instanceof Error ? error.message : String(error);
    }
  }
  if (picked === "new_issue" || picked === "not_related" || fallback) {
    proposalId = materialize(db, id, link, now);
    if (proposalId && link.decision.conclusion === "triage_issue") await deps.approveProposal(proposalId, actor);
  }
  const resolution = { choice: picked, proposal_id: proposalId, fallback_reason: fallback, actor, at: now.toISOString() };
  db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
    [picked === "done" ? "ignored" : "actioned", JSON.stringify({ ...link, resolution }), now.toISOString(), id]);
  createPiActionEvent(db, { action_id: `own_session_link:${id}`, actor, event_type: "own_session.link_response",
    decision: picked, reason: fallback, payload_json: JSON.stringify({ attention_item_id: id, session_key: link.session_key, proposal_id: proposalId }) });
  recordBrainEvent(db, {
    origin: "owner_decision", kind: "own_session_link", subjectRef: `own_session:${link.session_key}`, now,
    title: `${CHOICE_TITLES[picked]}：${requestTitle(link)}${fallback ? `（发不进会话：${fallback}，已改为${link.decision.conclusion === "reply_draft" ? "起草回复" : "另开"}）` : ""}`,
    detail: { attention_item_id: id, choice: picked, proposal_id: proposalId, fallback_reason: fallback }
  });
  return { id, choice: picked, proposal_id: proposalId, fallback_reason: fallback };
}

const CHOICE_TITLES: Record<OwnSessionLinkChoice, string> = {
  continue: "接着在自己的会话里做", new_issue: "另开", done: "已经在自己的会话里做完了", not_related: "不是那个会话"
};

/** 按原结论建提案，并把提案挂回分拣结论上。 */
function materialize(db: RunnerDatabase, id: number, link: OwnSessionLink, now: Date): string {
  const chat = getInboxChat(db, link.inbox_chat_id);
  if (!chat) return "";
  const proposalId = createDecisionProposal(db, {
    runId: link.inbox_triage_run_id, index: link.decision_index, chat, evidence: link.evidence, now,
    decision: { ...link.decision, memories: [] }, project: link.project, skill: link.skill
  });
  if (proposalId) db.sqlite.run("update inbox_decisions set proposal_id=? where attention_item_id=? and proposal_id=''", [proposalId, id]);
  return proposalId;
}

export class OwnSessionLinkError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "OwnSessionLinkError"; }
}
