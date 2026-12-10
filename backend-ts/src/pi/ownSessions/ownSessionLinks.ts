import { linkEntity, matterForEntity } from "../matters/matterStore.ts";
/**
 * ADR-XW-0102 §4.3：分拣发现这件事和你自己在做的某个会话有关时，不直接建单或起草，先问你。
 *
 * 卡片带着原结论（建 issue / 回复草稿 / 技能执行）。你选：
 * - continue 接着做：把对方原话发进那个会话（续聊，ADR-0099 §2.11）；发不了就退回按原结论处理；
 * - new_issue 另开：按原结论处理，建 issue 时直接建好（你已经点过头了）；
 * - done 已经做完了：始终可选（分拣认为已做完时排第一），什么也不建；
 * - later 先不做：记成一条只在待办列表里的待办（不出卡、不建 issue、不发进会话），之后在待办列表里完成 / 忽略；
 * - ignore 不用管：直接关闭卡片（不建 issue、不建待办、不发进会话），并记一条分拣纠正（expected=ignore），避免同类消息再次误报；
 * - not_related 不是这个：按原结论处理，并记一条纠正，以后同类判断更谨慎；
 * - continue:<会话> 关联错了会话：改发进用户选的那个会话，也记一条纠正（不必为此另开任务）。
 * 这张卡不进放权规则，始终问。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { ANNOTATION_CONCLUSIONS, upsertInboxTriageAnnotation, type AnnotationConclusion } from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { createAttentionInboxItem, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { createDecisionProposal } from "../inbox/triageApplyWrites.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { choicesFor, ownSessionDisplay, readOwnSessionLink, requestTitle, SWITCH_SESSION_PREFIX, type OwnSessionLink, type OwnSessionLinkChoice } from "./ownSessionLinkItem.ts";
import { composeOwnSessionContinuationPrompt } from "./ownSessionContinuationPrompt.ts";
import { agentSessionLabel } from "../../app/externalAgentSessions.ts";
import { OWN_SESSION_LINK_MESSAGE_PREFIX } from "../../app/linkedSessionContinuations.ts";
import { bt } from "../../i18n/text.ts";
export { OWN_SESSION_LINK_INTENT, OWN_SESSION_LINK_CHOICES, SWITCH_SESSION_PREFIX, choicesFor, linkChoices, createOwnSessionLinkItem, notRelatedLinkCorrections, ownSessionLinkCard, ownSessionLinkMessage, readOwnSessionLink, type OwnSessionLink, type OwnSessionLinkChoice } from "./ownSessionLinkItem.ts";

export type OwnSessionLinkDeps = {
  /** 续聊：把话发进原会话。发不了时抛错，错误信息会告诉用户。 */
  send: (sessionKey: string, text: string, clientMessageId: string) => Promise<unknown>;
  /** 批准并执行一个提案（建 issue 用）。 */
  approveProposal: (proposalId: string, actor: string) => Promise<void>;
  /** 可选：测试或调用方注入的续聊提示词合成模型；未传时按脑模型配置自动选择并平滑回退。 */
  composePromptModel?: TriageModel;
};

export type OwnSessionLinkResult = { id: number; choice: OwnSessionLinkChoice; proposal_id: string; fallback_reason: string; session_key: string; todo_id: number };

export async function respondOwnSessionLink(
  db: RunnerDatabase, deps: OwnSessionLinkDeps, id: number, choice: string, actor: string, now = new Date()
): Promise<OwnSessionLinkResult> {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new OwnSessionLinkError(403, "user required");
  const current = readOwnSessionLink(db, id);
  if (!current) throw new OwnSessionLinkError(404, bt("b.pi.ownSessions.ownSessionLinks.1"));
  if (current.status !== "new") throw new OwnSessionLinkError(409, bt("b.pi.ownSessions.ownSessionLinks.2"));
  const { link } = current;
  // 改选的会话不要求还在卡上的候选里（候选随最近活跃变化），只要是上报过、hub 认得的会话。
  const switched = choice.startsWith(SWITCH_SESSION_PREFIX) ? choice.slice(SWITCH_SESSION_PREFIX.length) : "";
  if (switched && (switched === link.session_key || !agentSessionLabel(db, switched))) throw new OwnSessionLinkError(400, bt("b.pi.ownSessions.ownSessionLinks.3"));
  if (!switched && !choicesFor(link).some(item => item.id === choice)) throw new OwnSessionLinkError(400, bt("b.pi.ownSessions.ownSessionLinks.4"));
  const picked = (switched ? "continue" : choice) as OwnSessionLinkChoice;
  const sessionKey = switched || link.session_key;
  let proposalId = "";
  let fallback = "";
  if (picked === "continue") {
    try {
      const prompt = await composeOwnSessionContinuationPrompt(db, link, sessionKey, { model: deps.composePromptModel });
      await deps.send(sessionKey, prompt, `${OWN_SESSION_LINK_MESSAGE_PREFIX}${id}`);
    } catch (error) {
      fallback = error instanceof Error ? error.message : String(error);
    }
  }
  if (picked === "new_issue" || picked === "not_related" || fallback) {
    proposalId = materialize(db, id, link, now);
    if (proposalId && link.decision.conclusion === "triage_issue") await deps.approveProposal(proposalId, actor);
  }
  if (picked === "continue" && !fallback && link.decision.matter_id
      && matterForEntity(db, "own_session", sessionKey) === null) {
    linkEntity(db, { matterId: link.decision.matter_id, entityType: "own_session", entityId: sessionKey, role: "execution", now });
  }
  const todoId = picked === "later" ? createLaterTodo(db, id, link, now) : 0;
  const resolution = { choice: picked, proposal_id: proposalId, fallback_reason: fallback, actor, at: now.toISOString(), session_key: sessionKey, ...(todoId ? { todo_id: todoId } : {}) };
  db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
    [picked === "done" || picked === "ignore" ? "ignored" : "actioned", JSON.stringify({ ...link, resolution }), now.toISOString(), id]);
  if (picked === "ignore" && link.inbox_triage_run_id > 0 && (ANNOTATION_CONCLUSIONS as readonly string[]).includes(link.decision.conclusion)) {
    const runExists = db.sqlite.query<{ id: number }, [number]>("select id from inbox_triage_runs where id=?").get(link.inbox_triage_run_id);
    if (runExists) {
      upsertInboxTriageAnnotation(db, {
        triage_run_id: link.inbox_triage_run_id,
        inbox_chat_id: link.inbox_chat_id,
        expected_conclusion: "ignore",
        expected_project: link.project?.project_id ?? "",
        note: "own_session_link:ignore",
        predicted_conclusion: link.decision.conclusion as AnnotationConclusion,
        event_ids: link.decision.event_ids ?? [],
        actor
      }, now);
    }
  }
  createPiActionEvent(db, { action_id: `own_session_link:${id}`, actor, event_type: "own_session.link_response",
    decision: picked, reason: fallback, payload_json: JSON.stringify({ attention_item_id: id, session_key: sessionKey, suggested_session_key: link.session_key, proposal_id: proposalId, todo_id: todoId }) });
  recordBrainEvent(db, {
    origin: "owner_decision", kind: "own_session_link", subjectRef: `own_session:${sessionKey}`, now,
    title: bt("b.pi.ownSessions.ownSessionLinks.10", { value: switched ? bt("b.pi.ownSessions.ownSessionLinks.6", { text: ownSessionDisplay(db, switched, bt("b.pi.ownSessions.ownSessionLinks.5")).text }) : CHOICE_TITLES()[picked], requestTitle: requestTitle(link), value2: fallback ? bt("b.pi.ownSessions.ownSessionLinks.9", { fallback, value: link.decision.conclusion === "reply_draft" ? bt("b.pi.ownSessions.ownSessionLinks.7") : bt("b.pi.ownSessions.ownSessionLinks.8") }) : "" }),
    detail: { attention_item_id: id, choice: picked, proposal_id: proposalId, fallback_reason: fallback, session_key: sessionKey, suggested_session_key: link.session_key }
  });
  return { id, choice: picked, proposal_id: proposalId, fallback_reason: fallback, session_key: sessionKey, todo_id: todoId };
}

const CHOICE_TITLES = (): Record<OwnSessionLinkChoice, string> => ({
  continue: bt("b.pi.ownSessions.ownSessionLinks.11"), new_issue: bt("b.pi.ownSessions.ownSessionLinks.8"), done: bt("b.pi.ownSessions.ownSessionLinks.12"), later: bt("b.pi.ownSessions.ownSessionLinks.13"), ignore: bt("b.pi.ownSessions.ownSessionLinks.ignore"), not_related: bt("b.pi.ownSessions.ownSessionLinks.14")
});

/**
 * 「先不做」：记成一条待办，沿用这张卡的上下文包，标题是对方要的事，说明里带上相关的会话。
 * `deferred`：只进待办列表，不再出「要你定」卡（网页待我处理、App 动态都不出）。
 */
function createLaterTodo(db: RunnerDatabase, id: number, link: OwnSessionLink, now: Date): number {
  const item = getAttentionInboxItem(db, id)!;
  const session = ownSessionDisplay(db, link.session_key, "").text;
  const summary = [link.note, session ? bt("b.pi.ownSessions.ownSessionLinks.15", { session }) : ""].filter(Boolean).join("\n") || requestTitle(link);
  return createAttentionInboxItem(db, {
    kind: "todo", source: item.source, bundle_id: item.bundle_id, intake_run_id: item.intake_run_id,
    title: requestTitle(link).slice(0, 200), summary, primary_intent: "todo", suggested_actions: ["todo"], confidence: 1,
    evidence_refs: link.evidence,
    schema_item: { inbox_chat_id: link.inbox_chat_id, inbox_triage_run_id: link.inbox_triage_run_id, due_at: "", risk: link.decision.risk,
      deferred: true, from_own_session_link: id, session_key: link.session_key }
  }, now).id;
}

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
