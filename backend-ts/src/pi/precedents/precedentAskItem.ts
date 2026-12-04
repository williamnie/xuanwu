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
import { handedOver, messageFeatures, type MessageKind } from "./handlingCases.ts";
import { actionFamily } from "./actionFamily.ts";
import type { PrecedentConflict, UnclearDelivery } from "./precedentCheck.ts";
import type { StandingHold, StandingMatch } from "./standingMatch.ts";

export const PRECEDENT_ASK_INTENT = "precedent_ask";
/** do 照以往的做法办（没有先例时是列出的第一种做法）；do2 列出的另一种做法；always 照做，并且以后这类都直接做；original 照玄武这次的判断办；reply 只回一句；ask 起草一句问对方；skip 不用管。 */
export type PrecedentAskChoice = "do" | "do2" | "always" | "original" | "reply" | "ask" | "skip";
export type PrecedentAsk = {
  inbox_chat_id: number; inbox_triage_run_id: number; decision_index: number;
  person_key: string; message_kind: MessageKind; sender_name: string; event_ids: number[];
  /** 没有先例可参考、对方也没说要做什么时，给用户选的另一种做法 */
  alternative?: string;
  action: string; stable: boolean; action_count: number; total: number; project_id: string;
  examples: Array<{ occurred_at: string; excerpt: string; action_label: string }>;
  decision: Omit<PlannedDecision, "memories" | "related_session">;
  project: DecisionProposalInput["project"]; skill: DecisionProposalInput["skill"]; evidence: string[];
  /** 命中用户的强设定时才有；hold 为空表示可以直接做 */
  standing?: { id: number; hold: StandingHold };
  resolution?: { choice: PrecedentAskChoice; proposal_id: string; issue_id: number; actor: string; at: string };
};

export function createPrecedentAskItem(
  db: RunnerDatabase, input: DecisionProposalInput & { conflict?: PrecedentConflict; unclear?: UnclearDelivery; standing?: StandingMatch; eventIds: number[]; bundleId: number; intakeRunId: number }
): number {
  const { standing, unclear } = input;
  const [first, alternative] = unclear ? deliveryActions(db) : [];
  const action = standing?.instruction.action_label ?? first ?? input.conflict!.action;
  const precedents = standing ? standing.precedents : input.conflict?.group.precedents ?? null;
  const { memories: _memories, related_session: _related, ...decision } = input.decision;
  const examples = precedents?.examples ?? [];
  const projectId = standing?.instruction.project_id || input.project?.project_id || examples.find((item) => item.project_id)?.project_id || input.chat.project_id || "";
  const ask: PrecedentAsk = {
    inbox_chat_id: input.chat.id, inbox_triage_run_id: input.runId, decision_index: input.index,
    person_key: standing?.person_key ?? (unclear ? unclear.sender_key && `${input.chat.source}:${unclear.sender_key}` : examples[0]!.person_key), message_kind: precedents?.message_kind ?? "deliver",
    sender_name: standing?.sender_name ?? unclear?.sender_name ?? input.conflict!.group.sender_name, event_ids: input.eventIds,
    action, ...(alternative ? { alternative } : {}), stable: Boolean(precedents?.stable_action), total: precedents?.total ?? 0,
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

/** 用户平时对交付的东西做得最多的两类事；记录不够时用常见的两种补上。正式环境不列。 */
function deliveryActions(db: RunnerDatabase): string[] {
  const used = db.sqlite.query<{ label: string }, []>(`select action_label as label from handling_cases
    where message_kind='deliver' and state='settled' and excluded=0 and action_label<>'' group by action_label order by count(*) desc, action_label limit 20`).all().map((row) => row.label);
  const byFamily = new Map<string, string>();
  for (const label of [...used, bt("b.pi.precedents.ask.defaultDeploy"), bt("b.pi.precedents.ask.defaultReview")]) {
    const family = actionFamily(label);
    if (["deploy_dev", "review", "fix"].includes(family) && !byFamily.has(family)) byFamily.set(family, label);
  }
  return [...byFamily.values()].slice(0, 2);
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

export function precedentAskChoices(ask: Pick<PrecedentAsk, "action" | "decision" | "skill" | "standing" | "person_key" | "alternative" | "message_kind">): Array<{ id: PrecedentAskChoice; label: string }> {
  const original = originalTitle(ask);
  return [
    { id: "do", label: ask.action },
    ...(ask.alternative ? [{ id: "do2" as const, label: ask.alternative }] : []),
    // 正式环境不在一键放开之列：要用户在对话里点名说。已经有设定的、头一回遇到的不问；长期设定目前只管交付。
    ...(!ask.standing && !ask.alternative && ask.message_kind === "deliver" && ask.person_key && actionFamily(ask.action) !== "deploy_prod" ? [{ id: "always" as const, label: bt("b.pi.precedents.ask.always", { action: ask.action }) }] : []),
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
  if (ask.alternative) return { headline: bt("b.pi.precedents.ask.unclearHeadline", { who }), body: bt("b.pi.precedents.ask.unclearBody"), quote };
  if (ask.message_kind === "confirm") return {
    headline: bt("b.pi.precedents.ask.confirmHeadline", { who, action: ask.action }),
    body: bt(ask.stable ? "b.pi.precedents.ask.confirmStable" : "b.pi.precedents.ask.confirmMixed", { total: ask.total, count: ask.action_count, action: ask.action }), quote
  };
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

/** 对方说的「没问题」指的是用户之前交付的哪一次。 */
export function confirmedDelivery(db: RunnerDatabase, ask: PrecedentAsk): { id: number; content: string } | null {
  return ask.message_kind === "confirm" && ask.event_ids.length ? handedOver(db, ask.inbox_chat_id, Math.min(...ask.event_ids)) : null;
}

/** 手机 App：单选 + 确认（沿用 inbox_decision 主题，旧 App 也能显示）。 */
export function precedentAskCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readPrecedentAsk(db, id);
  if (!current || current.status !== "new") return null;
  const message = precedentAskMessage(db, current.ask);
  const choices = precedentAskChoices(current.ask);
  return {
    schema: "app.card.v1", id: `precedent-ask:${id}`, kind: "decide", tone: "wait", label: bt(current.ask.alternative ? "b.pi.precedents.ask.unclearLabel" : "b.pi.precedents.ask.label"),
    subject_ref: { type: "inbox_decision", id: `precedent-ask:${id}` }, headline: message.headline, body: message.body,
    evidence: [{ label: bt("b.pi.precedents.ask.quote"), text: message.quote.slice(0, 600) || message.headline }],
    choices, default_choice: choices[0]!.id,
    risk: "low", primary: { label: bt("b.pi.precedents.ask.confirm"), decision: "approve" }, secondary: [], updated_at: current.updated_at
  };
}
