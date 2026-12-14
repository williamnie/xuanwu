/** ADR-XW-0103 §7.3：用户在确认卡上选了之后怎么办。给别人的话都只起草，仍由用户点发送。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { createDecisionProposal, type DecisionProposalInput } from "../inbox/triageApplyWrites.ts";
import { saveStandingInstruction, getStandingInstruction, markStandingUsed } from "../../db/repositories/pi/standingInstructions.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";
import { bt } from "../../i18n/text.ts";
import { messageFeatures } from "./handlingCases.ts";
import type { StandingHold } from "./standingMatch.ts";
import { mergeIntoOpenIssue, openSameActionIssue, understoodText } from "./standingFollowup.ts";
import { confirmedDelivery, precedentAskChoices, precedentAskMessage, precedentAskQuote, readPrecedentAsk, type PrecedentAsk, type PrecedentAskChoice } from "./precedentAskItem.ts";

export type PrecedentAskDeps = {
  /** 批准并执行提案；start 时把建好的任务直接入队，dependsOn 里的任务完成后才开跑。返回任务 id（不是任务则为 0）。 */
  approveProposal: (proposalId: string, actor: string, start: boolean, options?: { dependsOn?: number[] }) => Promise<number>;
};
export type PrecedentAskResult = { id: number; choice: PrecedentAskChoice; proposal_id: string; issue_id: number; needs_project: boolean };

export async function respondPrecedentAsk(
  db: RunnerDatabase, deps: PrecedentAskDeps, id: number, choice: string, actor: string, now = new Date()
): Promise<PrecedentAskResult> {
  if (!actor || /^(system|pi|gate|inbox_autonomy|standing)(:|$)/i.test(actor)) throw new PrecedentAskError(403, "user required");
  const current = readPrecedentAsk(db, id);
  if (!current) throw new PrecedentAskError(404, bt("b.pi.precedents.ask.missing"));
  if (current.status !== "new") throw new PrecedentAskError(409, bt("b.pi.precedents.ask.answered"));
  const choices = precedentAskChoices(current.ask);
  const picked = choices.find((item) => item.id === choice)?.id;
  if (!picked) throw new PrecedentAskError(400, bt("b.pi.precedents.ask.badChoice"));
  // 选了另一种做法，后面就都按它来。
  const ask = picked === "do2" ? { ...current.ask, action: current.ask.alternative! } : current.ask;
  const proposalId = picked === "skip" ? "" : createProposal(db, id, ask, picked === "always" ? "do" : picked, now);
  // 项目定不下来时留着普通的建任务卡，让用户选项目。
  const doing = picked === "do" || picked === "do2" || picked === "always";
  const needsProject = proposalId !== "" && doing && !ask.project_id
    || picked === "original" && ask.decision.conclusion === "triage_issue" && Boolean(ask.project?.confirmation_required);
  const issueId = (doing || picked === "original") && proposalId && !needsProject ? await deps.approveProposal(proposalId, actor, true) : 0;
  const resolution = { choice: picked, proposal_id: proposalId, issue_id: issueId, actor, at: now.toISOString() };
  db.transaction(() => {
    db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
      [picked === "skip" ? "ignored" : "actioned", JSON.stringify({ ...ask, resolution }), now.toISOString(), id]);
    recordChoice(db, id, ask, picked, now);
    if (picked === "always") saveStandingInstruction(db, {
      person_key: ask.person_key, person_name: ask.sender_name, message_kind: ask.message_kind, project_id: ask.project_id,
      action_label: ask.action, mode: "auto", user_words: precedentAskChoices(ask).find((item) => item.id === "always")!.label
    }, actor, now);
    createPiActionEvent(db, { action_id: `precedent_ask:${id}`, actor, event_type: "precedent.ask_response", decision: picked, reason: "",
      payload_json: JSON.stringify({ attention_item_id: id, action: ask.action, proposal_id: proposalId, issue_id: issueId }) });
    recordBrainEvent(db, {
      origin: "owner_decision", kind: "precedent_ask", subjectRef: `inbox_chat:${ask.inbox_chat_id}`, now,
      title: `${precedentAskMessage(db, ask).headline} → ${choices.find((item) => item.id === picked)!.label}`,
      detail: { attention_item_id: id, choice: picked, proposal_id: proposalId, issue_id: issueId }
    });
  }).immediate();
  return { id, choice: picked, proposal_id: proposalId, issue_id: issueId, needs_project: needsProject };
}

/**
 * §7.4 强设定：程序替用户选「照做」。没做成就把卡留着让用户定，事情不会丢。
 * 不记先例（否则玄武拿自己的行为证明自己），后台归纳也跳过这一条。
 */
export async function runStandingAsk(db: RunnerDatabase, deps: PrecedentAskDeps, id: number, holdNow: () => StandingHold, now = new Date()): Promise<number> {
  const current = readPrecedentAsk(db, id);
  const instruction = current?.ask.standing && getStandingInstruction(db, current.ask.standing.id);
  if (!current || current.status !== "new" || !instruction || current.ask.standing!.hold !== "") return 0;
  const { ask } = current;
  // 出卡到执行之间用户可能已经撤销了设定。
  const hold = !instruction.active || instruction.mode !== "auto" ? "ask_first" : holdNow();
  if (hold) { setHold(db, id, ask, hold, now); return 0; }
  const actor = `standing:${instruction.id}`;
  // 同一个人刚交代过同一件事、任务还没办完：没开跑就并进去，开跑了就排在它后面，不并行开第二个。
  const previous = openSameActionIssue(db, id, ask, now);
  let issueId: number;
  try {
    if (previous && !previous.started) {
      mergeIntoOpenIssue(db, previous.issue_id, ask);
      issueId = previous.issue_id;
    } else {
      issueId = await deps.approveProposal(createProposal(db, id, ask, "do", now, true), actor, true,
        previous ? { dependsOn: [previous.issue_id] } : undefined);
    }
    if (!issueId) throw new Error("standing instruction created no issue");
  } catch (error) {
    console.warn("[standing] run failed:", error instanceof Error ? error.message : error);
    setHold(db, id, ask, "failed", now);
    return 0;
  }
  db.transaction(() => {
    db.sqlite.run("update attention_inbox_items set status='actioned', schema_item_json=?, updated_at=? where id=?",
      [JSON.stringify({ ...ask, resolution: { choice: "do", proposal_id: "", issue_id: issueId, actor, at: now.toISOString() } }), now.toISOString(), id]);
    db.sqlite.run(`insert or ignore into handling_cases (decision_id, inbox_chat_id, person_key, message_kind, outcome_source, state, occurred_at, settled_at)
      select id, inbox_chat_id, ?, ?, 'standing', 'unknown', ?, ? from inbox_decisions where attention_item_id=?`,
      [ask.person_key, ask.message_kind, now.toISOString(), now.toISOString(), id]);
    markStandingUsed(db, instruction.id, now);
    createPiActionEvent(db, { action_id: `precedent_ask:${id}`, actor, event_type: "standing.auto_run", decision: "auto", reason: "",
      payload_json: JSON.stringify({ attention_item_id: id, standing_id: instruction.id, action: ask.action, issue_id: issueId,
        ...(previous ? { previous_issue_id: previous.issue_id, merged: !previous.started } : {}) }) });
  }).immediate();
  const who = ask.sender_name || instruction.person_name;
  const notice = !previous ? bt("b.pi.precedents.standing.started", { who, action: ask.action, id: issueId })
    : !previous.started ? bt("b.pi.precedents.standing.merged", { who, id: issueId })
    : bt("b.pi.precedents.standing.queued", { who, action: ask.action, id: issueId, previous: previous.issue_id });
  sendContactMessage(db, {
    kind: "pi_user_notice", idempotencyKey: `standing-run:${id}`, now, issueID: issueId, projectID: ask.project_id, text: notice
  });
  return issueId;
}

function setHold(db: RunnerDatabase, id: number, ask: PrecedentAsk, hold: StandingHold, now: Date): void {
  const next = { ...ask, standing: { ...ask.standing!, hold } };
  const message = precedentAskMessage(db, next);
  db.sqlite.run("update attention_inbox_items set schema_item_json=?, title=?, summary=?, updated_at=? where id=? and status='new'",
    [JSON.stringify(next), message.headline, message.body, now.toISOString(), id]);
}

const CHOICE_ORDER: PrecedentAskChoice[] = ["do", "original", "reply", "ask", "do2"];

function createProposal(db: RunnerDatabase, id: number, ask: PrecedentAsk, choice: PrecedentAskChoice, now: Date, auto = false): string {
  const chat = getInboxChat(db, ask.inbox_chat_id);
  if (!chat) return "";
  const base = { ...ask.decision, memories: [] };
  // 提案按 run + 序号去重。每个选项各用一个序号：先选的执行失败后改选别的，不能拿回先选的那张。
  const index = (CHOICE_ORDER.indexOf(choice) + 1) * 100 + ask.decision_index;
  const input: DecisionProposalInput = { runId: ask.inbox_triage_run_id, index, chat, evidence: ask.evidence, now, decision: base, project: ask.project, skill: ask.skill };
  if (choice === "do" || choice === "do2") {
    const quote = precedentAskQuote(db, ask);
    const confirmed = confirmedDelivery(db, ask);
    // 分拣模型看过上下文，它写的任务常比单条原话完整（「这两个」指哪两个分支），分支和提交号一起从它那里取。
    const understood = understoodText(ask);
    const { branches, commits } = messageFeatures([quote, confirmed?.content ?? "", understood].filter(Boolean).join("\n"));
    input.skill = null;
    input.project = { project_id: ask.project_id, confidence: ask.project_id ? 1 : 0, confirmation_required: !ask.project_id };
    // 同一批交付可能被拆成几个结论，原文要带齐。
    input.evidence = [...new Set([...ask.evidence, ...(confirmed ? [confirmed.id] : []), ...ask.event_ids].map((ref) => typeof ref === "number" ? `external_event:${ref}` : ref))];
    input.decision = { ...base, event_ids: [...(confirmed ? [confirmed.id] : []), ...ask.event_ids], conclusion: "triage_issue", reason: precedentAskMessage(db, ask).headline, issue: {
      title: bt("b.pi.precedents.ask.issueTitle", { action: ask.action, what: (branches.length ? branches : commits).join("、").slice(0, 120) || ask.sender_name }),
      body: [bt(ask.message_kind === "confirm" ? "b.pi.precedents.ask.confirmIssueBody" : "b.pi.precedents.ask.issueBody", { action: ask.action }), understood]
        .filter(Boolean).join("\n\n"),
      goal: { text: ask.action, basis: bt(auto ? "b.pi.inbox.issueGoal.standing" : "b.pi.inbox.issueGoal.chosen", { who: ask.sender_name }) },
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
  const action = choice === "do" || choice === "do2" || choice === "always" ? ask.action : choice === "reply" ? "回复说明" : choice === "skip" ? "不处理" : "";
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
