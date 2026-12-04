/** ADR-XW-0103 §7.3：用户在确认卡上选了之后怎么办。给别人的话都只起草，仍由用户点发送。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { createDecisionProposal, type DecisionProposalInput } from "../inbox/triageApplyWrites.ts";
import { bt } from "../../i18n/text.ts";
import { messageFeatures } from "./handlingCases.ts";
import { precedentAskChoices, precedentAskMessage, precedentAskQuote, readPrecedentAsk, type PrecedentAsk, type PrecedentAskChoice } from "./precedentAskItem.ts";

export type PrecedentAskDeps = {
  /** 批准并执行提案；start 时把建好的任务直接入队。返回任务 id（不是任务则为 0）。 */
  approveProposal: (proposalId: string, actor: string, start: boolean) => Promise<number>;
};
export type PrecedentAskResult = { id: number; choice: PrecedentAskChoice; proposal_id: string; issue_id: number; needs_project: boolean };

export async function respondPrecedentAsk(
  db: RunnerDatabase, deps: PrecedentAskDeps, id: number, choice: string, actor: string, now = new Date()
): Promise<PrecedentAskResult> {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new PrecedentAskError(403, "user required");
  const current = readPrecedentAsk(db, id);
  if (!current) throw new PrecedentAskError(404, bt("b.pi.precedents.ask.missing"));
  if (current.status !== "new") throw new PrecedentAskError(409, bt("b.pi.precedents.ask.answered"));
  const { ask } = current;
  const picked = precedentAskChoices(ask).find((item) => item.id === choice)?.id;
  if (!picked) throw new PrecedentAskError(400, bt("b.pi.precedents.ask.badChoice"));
  const proposalId = picked === "skip" ? "" : createProposal(db, id, ask, picked, now);
  // 项目定不下来时留着普通的建任务卡，让用户选项目。
  const needsProject = proposalId !== "" && picked === "do" && !ask.project_id
    || picked === "original" && ask.decision.conclusion === "triage_issue" && Boolean(ask.project?.confirmation_required);
  const issueId = (picked === "do" || picked === "original") && proposalId && !needsProject ? await deps.approveProposal(proposalId, actor, true) : 0;
  const resolution = { choice: picked, proposal_id: proposalId, issue_id: issueId, actor, at: now.toISOString() };
  db.transaction(() => {
    db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
      [picked === "skip" ? "ignored" : "actioned", JSON.stringify({ ...ask, resolution }), now.toISOString(), id]);
    recordChoice(db, id, ask, picked, now);
    createPiActionEvent(db, { action_id: `precedent_ask:${id}`, actor, event_type: "precedent.ask_response", decision: picked, reason: "",
      payload_json: JSON.stringify({ attention_item_id: id, action: ask.action, proposal_id: proposalId, issue_id: issueId }) });
    recordBrainEvent(db, {
      origin: "owner_decision", kind: "precedent_ask", subjectRef: `inbox_chat:${ask.inbox_chat_id}`, now,
      title: `${precedentAskMessage(db, ask).headline} → ${precedentAskChoices(ask).find((item) => item.id === picked)!.label}`,
      detail: { attention_item_id: id, choice: picked, proposal_id: proposalId, issue_id: issueId }
    });
  }).immediate();
  return { id, choice: picked, proposal_id: proposalId, issue_id: issueId, needs_project: needsProject };
}

const CHOICE_ORDER: PrecedentAskChoice[] = ["do", "original", "reply", "ask"];

function createProposal(db: RunnerDatabase, id: number, ask: PrecedentAsk, choice: PrecedentAskChoice, now: Date): string {
  const chat = getInboxChat(db, ask.inbox_chat_id);
  if (!chat) return "";
  const base = { ...ask.decision, memories: [] };
  // 提案按 run + 序号去重。每个选项各用一个序号：先选的执行失败后改选别的，不能拿回先选的那张。
  const index = (CHOICE_ORDER.indexOf(choice) + 1) * 100 + ask.decision_index;
  const input: DecisionProposalInput = { runId: ask.inbox_triage_run_id, index, chat, evidence: ask.evidence, now, decision: base, project: ask.project, skill: ask.skill };
  if (choice === "do") {
    const quote = precedentAskQuote(db, ask);
    const { branches, commits } = messageFeatures(quote);
    input.skill = null;
    input.project = { project_id: ask.project_id, confidence: ask.project_id ? 1 : 0, confirmation_required: !ask.project_id };
    input.decision = { ...base, conclusion: "triage_issue", reason: precedentAskMessage(db, ask).headline, issue: {
      title: bt("b.pi.precedents.ask.issueTitle", { action: ask.action, what: (branches.length ? branches : commits).join("、").slice(0, 120) || ask.sender_name }),
      body: bt("b.pi.precedents.ask.issueBody", { action: ask.action, who: ask.sender_name, quote: quote.split("\n").map((line) => `> ${line}`).join("\n") }),
      project_id: ask.project_id, project_confidence: ask.project_id ? 1 : 0
    } };
  } else if (choice === "reply" || choice === "ask") {
    const drafted = choice === "reply" && base.conclusion === "reply_draft" ? base.draft : "";
    input.decision = { ...base, conclusion: "reply_draft", purpose: bt(choice === "ask" ? "b.pi.precedents.ask.askPurpose" : "b.pi.precedents.ask.replyPurpose"),
      draft: drafted || bt(choice === "ask" ? "b.pi.precedents.ask.askDraft" : "b.pi.precedents.ask.replyDraft", { action: ask.action }) };
  }
  const proposalId = createDecisionProposal(db, input);
  if (proposalId) db.sqlite.run("update inbox_decisions set proposal_id=? where attention_item_id=? and proposal_id=''", [proposalId, id]);
  return proposalId;
}

/** 用户当面选的就是最可靠的先例，直接记下，不等后台归纳。问对方、照玄武判断办的，等有了结果再归纳。 */
function recordChoice(db: RunnerDatabase, id: number, ask: PrecedentAsk, choice: PrecedentAskChoice, now: Date): void {
  const action = choice === "do" ? ask.action : choice === "reply" ? "回复说明" : choice === "skip" ? "不处理" : "";
  const decision = db.sqlite.query<{ id: number }, [number]>("select id from inbox_decisions where attention_item_id=? order by id limit 1").get(id);
  if (!action || !decision) return;
  const quote = precedentAskQuote(db, ask);
  db.sqlite.run(
    `insert or replace into handling_cases (decision_id, inbox_chat_id, person_key, project_id, message_kind, features_json, event_ids_json, excerpt,
       triage_conclusion, action_label, outcome_source, evidence_refs_json, certainty, state, occurred_at, settled_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user_choice', ?, 'observed', 'settled', ?, ?)`,
    [decision.id, ask.inbox_chat_id, ask.person_key, ask.project_id, ask.message_kind, JSON.stringify(messageFeatures(quote)), JSON.stringify(ask.event_ids),
      quote.replace(/\s+/g, " ").slice(0, 120), ask.decision.conclusion, action, JSON.stringify([{ source: "user_choice", at: now.toISOString() }]), now.toISOString(), now.toISOString()]
  );
}

export class PrecedentAskError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "PrecedentAskError"; }
}
