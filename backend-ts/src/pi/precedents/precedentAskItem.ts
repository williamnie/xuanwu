/**
 * ADR-XW-0103 §7.3 确认卡：结论和用户以往的做法对不上时，不照结论办，先问用户。
 * 叶子模块：triageApply 引用它，不能反过来引入分拣的实现。答复在 precedentAsk.ts。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createAttentionInboxItem, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import type { AppCard } from "../../app/appContract.ts";
import type { DecisionProposalInput } from "../inbox/triageApplyWrites.ts";
import type { PlannedDecision } from "../inbox/triageApply.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";
import { messageFeatures, type MessageKind } from "./handlingCases.ts";
import { actionFamily, type PrecedentConflict } from "./precedentCheck.ts";
import type { StandingHold, StandingMatch } from "./standingMatch.ts";

export const PRECEDENT_ASK_INTENT = "precedent_ask";
/** do 照以往的做法办；always 照做，并且以后这类都直接做；original 照玄武这次的判断办；reply 只回一句；ask 起草一句问对方；skip 不用管。 */
export type PrecedentAskChoice = "do" | "always" | "original" | "reply" | "ask" | "skip";
export type PrecedentAsk = {
  inbox_chat_id: number; inbox_triage_run_id: number; decision_index: number;
  person_key: string; message_kind: MessageKind; sender_name: string; event_ids: number[];
  action: string; stable: boolean; action_count: number; total: number; project_id: string;
  examples: Array<{ occurred_at: string; excerpt: string; action_label: string }>;
  decision: Omit<PlannedDecision, "memories" | "related_session">;
  project: DecisionProposalInput["project"]; skill: DecisionProposalInput["skill"]; evidence: string[];
  /** 命中用户的强设定时才有；hold 为空表示可以直接做 */
  standing?: { id: number; hold: StandingHold };
  resolution?: { choice: PrecedentAskChoice; proposal_id: string; issue_id: number; actor: string; at: string };
};

export function createPrecedentAskItem(
  db: RunnerDatabase, input: DecisionProposalInput & { conflict?: PrecedentConflict; standing?: StandingMatch; eventIds: number[]; bundleId: number; intakeRunId: number }
): number {
  const { standing } = input;
  const action = standing?.instruction.action_label ?? input.conflict!.action;
  const precedents = standing ? standing.precedents : input.conflict!.group.precedents;
  const { memories: _memories, related_session: _related, ...decision } = input.decision;
  const examples = precedents?.examples ?? [];
  const projectId = standing?.instruction.project_id || input.project?.project_id || examples.find((item) => item.project_id)?.project_id || input.chat.project_id || "";
  const ask: PrecedentAsk = {
    inbox_chat_id: input.chat.id, inbox_triage_run_id: input.runId, decision_index: input.index,
    person_key: standing?.person_key ?? examples[0]!.person_key, message_kind: precedents?.message_kind ?? "deliver",
    sender_name: standing?.sender_name ?? input.conflict!.group.sender_name, event_ids: input.eventIds,
    action, stable: Boolean(precedents?.stable_action), total: precedents?.total ?? 0,
    action_count: precedents?.actions.find((item) => item.label === action)?.count ?? 0,
    project_id: projectId,
    ...(standing ? { standing: { id: standing.instruction.id, hold: standing.hold || (certainProject(input, examples) === projectId && projectId ? "" : "no_project") } } : {}),
    examples: examples.map((item) => ({ occurred_at: item.occurred_at, excerpt: item.excerpt, action_label: item.action_label })),
    decision, project: input.project ?? null, skill: input.skill ?? null, evidence: input.evidence
  };
  const message = precedentAskMessage(db, ask);
  return createAttentionInboxItem(db, {
    source: input.chat.source, bundle_id: input.bundleId, intake_run_id: input.intakeRunId,
    title: message.headline, summary: message.body, primary_intent: PRECEDENT_ASK_INTENT,
    suggested_actions: precedentAskChoices(ask).map((choice) => choice.id), confidence: decision.confidence,
    urgency: decision.risk === "high" ? "high" : "", evidence_refs: input.evidence, schema_item: ask
  }, input.now).id;
}

/** 自动开工前项目要拿得准：用户指定的、把握够的、会话绑定的，或以往只在一个项目里做过。 */
function certainProject(input: Pick<DecisionProposalInput, "project" | "chat"> & { standing?: StandingMatch }, examples: Array<{ project_id: string }>): string {
  const past = [...new Set(examples.map((item) => item.project_id).filter(Boolean))];
  return input.standing?.instruction.project_id || (input.project?.project_id ? (input.project.confirmation_required ? "" : input.project.project_id) : "")
    || (input.project?.project_id ? "" : (past.length === 1 ? past[0]! : past.length ? "" : input.chat.project_id));
}

export function readPrecedentAsk(db: RunnerDatabase, id: number): { status: string; ask: PrecedentAsk; updated_at: string } | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== PRECEDENT_ASK_INTENT) return null;
  return { status: item.status, ask: item.schema_item as PrecedentAsk, updated_at: item.updated_at };
}

export function precedentAskChoices(ask: Pick<PrecedentAsk, "action" | "decision" | "skill" | "standing" | "person_key">): Array<{ id: PrecedentAskChoice; label: string }> {
  const original = originalTitle(ask);
  return [
    { id: "do", label: ask.action },
    // 正式环境不在一键放开之列：要用户在对话里点名说。已经有设定的不再重复问。
    ...(!ask.standing && ask.person_key && actionFamily(ask.action) !== "deploy_prod" ? [{ id: "always" as const, label: bt("b.pi.precedents.ask.always", { action: ask.action }) }] : []),
    ...(original ? [{ id: "original" as const, label: bt("b.pi.precedents.ask.original", { title: original.slice(0, 40) }) }] : []),
    { id: "reply", label: bt("b.pi.precedents.ask.reply") },
    { id: "ask", label: bt("b.pi.precedents.ask.ask") },
    { id: "skip", label: bt("b.pi.precedents.ask.skip") }
  ];
}

/** 玄武这次的判断本身也是一件能做的事时，留作一个选项。 */
function originalTitle({ decision, skill }: Pick<PrecedentAsk, "decision" | "skill">): string {
  if (decision.conclusion === "triage_issue") return redactSensitiveText(decision.issue?.title ?? "");
  return decision.conclusion === "run_skill" && skill ? redactSensitiveText(skill.summary) : "";
}

export function precedentAskMessage(db: RunnerDatabase, ask: PrecedentAsk): { headline: string; body: string; quote: string } {
  const quote = precedentAskQuote(db, ask);
  const { branches } = messageFeatures(quote);
  const who = ask.sender_name || getInboxChat(db, ask.inbox_chat_id)?.label || bt("b.pi.precedents.ask.someone");
  return {
    headline: branches.length > 1
      ? bt("b.pi.precedents.ask.headlineMany", { who, count: branches.length, action: ask.action })
      : bt("b.pi.precedents.ask.headline", { who, action: ask.action }),
    body: ask.standing ? bt(`b.pi.precedents.hold.${ask.standing.hold || "failed"}`, { action: ask.action }) : bt(ask.stable ? "b.pi.precedents.ask.stable" : "b.pi.precedents.ask.mixed", { total: ask.total, count: ask.action_count, action: ask.action }),
    quote
  };
}

export function precedentAskQuote(db: RunnerDatabase, ask: PrecedentAsk): string {
  return redactSensitiveText(getInboxChatMessagesByIds(db, ask.inbox_chat_id, ask.event_ids).filter((message) => !message.is_self)
    .map((message) => message.content.trim().slice(0, 2000)).filter(Boolean).join("\n"));
}

/** 手机 App：单选 + 确认（沿用 inbox_decision 主题，旧 App 也能显示）。 */
export function precedentAskCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readPrecedentAsk(db, id);
  if (!current || current.status !== "new") return null;
  const message = precedentAskMessage(db, current.ask);
  const choices = precedentAskChoices(current.ask);
  return {
    schema: "app.card.v1", id: `precedent-ask:${id}`, kind: "decide", tone: "wait", label: bt("b.pi.precedents.ask.label"),
    subject_ref: { type: "inbox_decision", id: `precedent-ask:${id}` }, headline: message.headline, body: message.body,
    evidence: [{ label: bt("b.pi.precedents.ask.quote"), text: message.quote.slice(0, 600) || message.headline }],
    choices, default_choice: choices[0]!.id,
    risk: "low", primary: { label: bt("b.pi.precedents.ask.confirm"), decision: "approve" }, secondary: [], updated_at: current.updated_at
  };
}
