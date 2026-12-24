import { resolveWaitingPerson } from "./matterWaiting.ts";
/**
 * v0.4.0 M1 T4（docs/v0.4.0-m1-design.md D3）：主 Pi 管事的工具。
 *
 * 每个工具都往 matter_events 写一条「决定」事件；主 Pi 回合结束后，程序按这些事件判断哪件事真的处理过了
 * （模型只回文字不算），没处理的走保守兜底。所以工具不需要额外的上下文，只要数据库。
 */
import { Type, type Static, type TSchema } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { enqueueIssue } from "../../db/repositories/issueActions.ts";
import { createIssue, ISSUE_TITLE_MAX_RUNES } from "../../db/repositories/issueCreate.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";
import { restoreExactRefs } from "../inbox/exactRefs.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { questionForDelivery } from "./matterDeliveryCheck.ts";
import { lookupQuestion } from "./matterLookups.ts";
import { updateMatterDraft, voidMatterDraft } from "./matterDrafts.ts";
import { FACT_NOTICE_SENT_EVENT, sendFactNotice } from "./factNotice.ts";
import { DISPATCH_PROPOSED_EVENT, draftMatterReply, needsOwnerGoAhead, REPLY_DRAFTED_EVENT } from "./entrustedMatter.ts";
import { isRunnerChatSource } from "../runnerTools/runnerChatAuthorization.ts";
import { answeredByOwner } from "./matterOwnerAnswers.ts";
import { heldIssuesOfMatter } from "./matterHeldAcceptance.ts";
import { mergeSettledMatter } from "./matterLinking.ts";
import { matterIdOfConversation } from "./matterSessionStore.ts";
import { assertMatterTurnLive } from "./matterToolGuard.ts";
import { activeMatterTurns } from "./matterTurns.ts";
import {
  appendMatterEvent, claimRedispatch, getMatter, linkEntity, MATTER_REDISPATCH_LIMIT, MatterError,
  isClosedStatus, ownerStopped, readMatterView, resolveMatterId, setMatterStatus, unseenMatterEvents, type MatterStatus, type MatterView, type StatusChange
} from "./matterStore.ts";

export const MATTER_TOOL_NAMES = [
  "matter_view", "matter_deliver", "matter_close", "matter_redispatch", "matter_ask_user", "matter_set_status", "matter_merge", "draft_reply", "draft_update", "draft_void", "draft_send_fact"
] as const;
export const MATTER_READ_TOOL_NAMES = ["matter_view"] as const;
/** 这些事件说明主 Pi 对这件事做了决定。 */
const ANSWERED_BY_OWNER_EVENT = "answered_by_owner";
const CLOSE_DEFERRED_EVENT = "close_deferred";
export const MATTER_DECISION_EVENT_KINDS = ["delivered", "closed", "redispatched", "asked_user", "status_set", "merged", "draft_updated", "draft_voided", "owner_dispatched", REPLY_DRAFTED_EVENT, DISPATCH_PROPOSED_EVENT, FACT_NOTICE_SENT_EVENT, ANSWERED_BY_OWNER_EVENT, CLOSE_DEFERRED_EVENT] as const;
export const MATTER_TEXT_MAX = 1000;
export type DeliveryMode = "push" | "brief" | "silent";

export type MatterToolContext = {
  /** 哪段会话在用这些工具；事项会话据此分得清是在结自己这件，还是别的事。 */
  conversationID?: string;
  source?: string; now?: () => Date; onIssueEnqueued?: (projectId: string) => void;
  /** 汇报发出前的小判断（matterDeliveryCheck.ts）；测试里替换。 */
  checkModel?: TriageModel;
};

const matterId = Type.Integer({ minimum: 1, description: "Matter id from the turn input." });

export function createMatterTools(db: RunnerDatabase, context: MatterToolContext = {}): ToolDefinition[] {
  const now = () => context.now?.() ?? new Date();
  const actor = context.source || "pi_main";
  const exact = (text: string) => restoreExactRefs(db, text);
  /** 主人在自己的对话里说要接着办，照办；后台回合才需要防着拿旧事实做决定。 */
  const fromOwner = isRunnerChatSource(context.source);
  const late = (id: number) => !fromOwner && answeredByOwner(db, id);
  /** 停掉的回合迟到的决定不算数；主人在自己的对话里可以把结了的事重新打开。 */
  const live = (id: number) => { if (!fromOwner) assertMatterTurnLive(db, resolveMatterId(db, id)); };
  const change: StatusChange = { reopen: fromOwner };
  const ownMatter = matterIdOfConversation(context.conversationID);
  /** 后台回合结案：正在跑的这个回合自己结的，让它把话说完；还有没看过的消息就先不结，留给下一个回合一起看。 */
  const closing = (id: number): { deferred: boolean; change: StatusChange } => {
    const target = resolveMatterId(db, id);
    const inTurn = ownMatter !== null || activeMatterTurns(db).has(target);
    if (fromOwner) return { deferred: false, change };
    return { deferred: inTurn && unseenMatterEvents(db, target).length > 0, change: { turn: ownMatter === null || resolveMatterId(db, ownMatter) === target ? "self" : undefined } };
  };
  return [
    tool("matter_view", "Read one matter in full: intents (requester's exact words), linked entities, recent events.",
      Type.Object({ matter_id: matterId }, { additionalProperties: false }),
      (input) => readMatterView(db, input.matter_id) ?? { error: "matter not found" }),
    tool("matter_deliver",
      "Decide how the owner hears about this matter. push = send now: required when a dispatched execution issue finished or failed, when the owner must do something now (name it in owner_action), or for things the owner handed over himself; brief = include in the next brief (for non-execution observations that need nothing from the owner); silent = nothing to tell. A push without owner_action goes to the brief instead, except for matters with a dispatched execution issue or things the owner handed over himself.",
      Type.Object({
        matter_id: matterId,
        mode: Type.Union([Type.Literal("push"), Type.Literal("brief"), Type.Literal("silent")]),
        text: Type.String({ maxLength: MATTER_TEXT_MAX, description: "What the owner reads: the result first, plain words. Empty for silent." }),
        owner_action: Type.Optional(Type.String({ maxLength: 300, description: "For push: the concrete thing the owner must do now (reply to someone, approve, decide, fix a blocker). Leave empty if nothing." }))
      }, { additionalProperties: false }),
      async (input) => {
        live(input.matter_id);
        const delivery = { matterId: input.matter_id, mode: input.mode, text: exact(input.text), ownerAction: input.owner_action, actor };
        if (input.mode !== "push") return deliverMatter(db, { ...delivery, now: now() });
        if (!late(input.matter_id)) {
          const { question, askedRefs } = await questionForDelivery(db, input.matter_id, delivery.text, context.checkModel);
          // 等小判断的这段时间里主人可能已经回了对方，或者事情已经停掉：写通知之前再看一次，连同刚补的问题一起作废。
          live(input.matter_id);
          if (!late(input.matter_id)) return deliverMatter(db, { ...delivery, question, askedRefs, now: now() });
        }
        if (!input.owner_action?.trim()) return deliverMatter(db, { ...delivery, now: now() });
        return { ...deliverMatter(db, { ...delivery, mode: "brief", now: now() }), downgraded_from: "push", reason: ANSWERED_BY_OWNER_NOTE };
      }),
    tool("matter_close",
      "Close a matter as done. List every thing the requester asked for (their exact words and any owner amendment, not merely the issue text) with the evidence that it is done. If any item is not met, the matter is not closed: use matter_redispatch or matter_ask_user instead.",
      Type.Object({
        matter_id: matterId,
        summary: Type.String({ minLength: 1, maxLength: MATTER_TEXT_MAX }),
        evidence_refs: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 }),
        requirements: Type.Array(Type.Object({
          asked: Type.String({ minLength: 1, maxLength: 300, description: "One thing the requester asked for, in their terms." }),
          evidence: Type.String({ maxLength: 300, description: "The fact that shows it is done; empty if there is none." }),
          met: Type.Boolean()
        }, { additionalProperties: false }), { minItems: 1, maxItems: 12 })
      }, { additionalProperties: false }),
      (input) => {
        live(input.matter_id);
        const { deferred, change } = closing(input.matter_id);
        return closeMatter(db, { matterId: input.matter_id, summary: input.summary, evidenceRefs: input.evidence_refs, requirements: input.requirements, actor, now: now(), deferred, change });
      }),
    tool("matter_redispatch",
      "The result does not satisfy the original intent: if an issue in this matter is waiting for your verdict (issue_accepted with awaiting_your_call), the same executor continues it in the same session with your instruction; otherwise a follow-up execution issue is created and enqueued. Do not call when the latest execution issue is still in triage/todo/in_progress (unless waiting for your verdict). Allowed at most once per intent; if the limit is reached, use matter_ask_user instead.",
      Type.Object({
        matter_id: matterId,
        instruction: Type.String({ minLength: 1, maxLength: 4000, description: "What is still unmet and the concrete follow-up work to perform." })
      }, { additionalProperties: false }),
      (input) => {
        live(input.matter_id);
        return redispatchMatter(db, { matterId: input.matter_id, instruction: input.instruction, actor, now: now(), onIssueEnqueued: context.onIssueEnqueued, change });
      }),
    tool("matter_ask_user", "The owner must decide something before this matter can move. Sends the question now and marks the matter waiting for the owner.",
      Type.Object({ matter_id: matterId, question: Type.String({ minLength: 1, maxLength: MATTER_TEXT_MAX }) }, { additionalProperties: false }),
      (input) => {
        if (late(input.matter_id)) return skipAnswered(db, input.matter_id, actor, now());
        live(input.matter_id);
        const asked = exact(input.question);
        const { question, refs } = lookupQuestion(db, input.matter_id, asked);
        return askUser(db, { matterId: input.matter_id, question: [asked, question].filter(Boolean).join("\n"), askedRefs: refs, actor, now: now(), change });
      }),
    tool("matter_set_status", "Record where a matter stands when nothing needs saying: in_progress, waiting_others, or dropped (no longer relevant).",
      Type.Object({
        matter_id: matterId,
        status: Type.Union([Type.Literal("in_progress"), Type.Literal("waiting_others"), Type.Literal("dropped")]),
        person: Type.Optional(Type.String({ maxLength: 160, description: "For waiting_others, name or sender key of the person asked to act." })),
        topic: Type.Optional(Type.String({ maxLength: 300 })),
        follow_up_after: Type.Optional(Type.String({ description: "ISO timestamp with time zone." })),
        reason: Type.String({ minLength: 1, maxLength: 300 })
      }, { additionalProperties: false }),
      // 已经结了的事改成 dropped 不碍事；还欠着的、又来了新消息的，旧回合连等谁、等什么都不能动。
      (input) => {
        if (late(input.matter_id) && !(input.status === "dropped" && getMatter(db, resolveMatterId(db, input.matter_id))?.closed_at)) return skipAnswered(db, input.matter_id, actor, now());
        live(input.matter_id);
        const end = input.status === "dropped" ? closing(input.matter_id) : null;
        if (end?.deferred) return deferClose(db, input.matter_id, actor, now());
        return setStatus(db, { matterId: input.matter_id, status: input.status, reason: input.reason, person: input.person, topic: input.topic, followUpAfter: input.follow_up_after, actor, now: now(), change: end?.change ?? change });
      }),
    tool("matter_merge", "Two matters are the same thing (for example a duplicate issue). Moves everything from `from` into `into`.",
      Type.Object({ from: matterId, into: matterId, reason: Type.String({ minLength: 1, maxLength: 300 }) }, { additionalProperties: false }),
      (input) => mergeAndRecord(db, { from: input.from, into: input.into, reason: input.reason, actor, now: now() })),
    tool("draft_reply", "Draft a reply to the colleague whose message started this matter (the original requester). It becomes a card; only the owner can send it.",
      Type.Object({ matter_id: matterId, text: Type.String({ minLength: 1, maxLength: 1200, description: "The reply in the owner's voice: the answer first, only facts you checked." }) }, { additionalProperties: false }),
      (input) => draftMatterReply(db, { matterId: input.matter_id, text: exact(input.text), actor, now: now() })),
    tool("draft_update", "Rewrite a reply draft so it matches the current facts. The owner still sends it.",
      Type.Object({
        draft_id: Type.String({ minLength: 1 }),
        entity_type: Type.Optional(Type.Union([Type.Literal("pi_action_proposal"), Type.Literal("im_reply_draft")])),
        text: Type.String({ minLength: 1, maxLength: 2000 })
      }, { additionalProperties: false }),
      (input) => updateMatterDraft(db, { draftId: input.draft_id, entityType: input.entity_type, text: exact(input.text), actor, now: now() })),
    tool("draft_send_fact",
      "Send a fresh one-to-one reply draft as the owner, without asking, ONLY when it is a pure factual notice (something was deployed, fixed, released, or a plain status/time/version fact). Never for questions, promises, apologies, refusals, opinions, small talk, or anything you are unsure about: those stay drafts for the owner. The program re-checks group chat, wording, sensitivity, quiet hours and the daily limit; if it holds the draft, leave it for the owner.",
      Type.Object({ draft_id: Type.String({ minLength: 1, description: "The pi_action_proposal id of the reply draft." }) }, { additionalProperties: false }),
      (input) => sendFactNotice(db, { proposalId: input.draft_id, now: now() })),
    tool("draft_void", "Withdraw a reply draft that should no longer be sent.",
      Type.Object({
        draft_id: Type.String({ minLength: 1 }),
        entity_type: Type.Optional(Type.Union([Type.Literal("pi_action_proposal"), Type.Literal("im_reply_draft")])),
        reason: Type.String({ minLength: 1, maxLength: 300 })
      }, { additionalProperties: false }),
      (input) => voidMatterDraft(db, { draftId: input.draft_id, entityType: input.entity_type, reason: input.reason, actor, now: now() }))
  ];
}

const ANSWERED_BY_OWNER_NOTE = "the owner already replied to this person after the messages this turn is about, so nothing was changed; do not ask the owner about it or reopen it. If the person has delivered what was asked, use matter_close; if real work is still left, use dispatch_start; otherwise stop here";

/** 不照办，只记一笔：这一回合算处理过，不再提醒它「去问主人」。 */
function skipAnswered(db: RunnerDatabase, matterId: number, actor: string, now: Date) {
  const matter = getMatter(db, resolveMatterId(db, matterId))!;
  appendMatterEvent(db, { matterId: matter.id, kind: ANSWERED_BY_OWNER_EVENT, dedupeKey: `${ANSWERED_BY_OWNER_EVENT}:${matter.id}:${now.toISOString()}:${crypto.randomUUID().slice(0, 8)}`, payload: { actor }, now });
  return { matter_id: matter.id, status: matter.status, skipped: true, reason: ANSWERED_BY_OWNER_NOTE };
}

/** 有这个回合没看过的消息：先不结，记一笔算这一回合处理过了，下一个回合带着新消息再定。 */
function deferClose(db: RunnerDatabase, matterId: number, actor: string, now: Date) {
  const matter = getMatter(db, resolveMatterId(db, matterId))!;
  appendMatterEvent(db, { matterId: matter.id, kind: CLOSE_DEFERRED_EVENT, dedupeKey: `${CLOSE_DEFERRED_EVENT}:${matter.id}:${now.toISOString()}:${crypto.randomUUID().slice(0, 8)}`, payload: { actor }, now });
  return { matter_id: matter.id, status: matter.status, closed: false, reason: "something new arrived that this turn has not seen, so the matter stays open; end the turn, the next one starts with it" };
}

export type MatterDeliveryResult = { matter_id: number; mode: DeliveryMode; delivery: string; downgraded_from?: "push"; reason?: string; question_added?: string };

function matterHasExecutionIssue(db: RunnerDatabase, matterId: number): boolean {
  return Boolean(db.sqlite.query<{ ok: number }, [number]>(
    "select 1 as ok from matter_links where matter_id = ? and entity_type = 'issue' and role = 'execution' limit 1"
  ).get(matterId));
}

export function deliverMatter(db: RunnerDatabase, input: {
  matterId: number; mode: DeliveryMode; text: string; ownerAction?: string; actor: string; now: Date;
  /** 程序在末尾补问主人的一句，以及它问的是哪几样东西（以后不再问）。 */
  question?: string; askedRefs?: string[];
}): MatterDeliveryResult {
  const id = resolveMatterId(db, input.matterId);
  const matter = getMatter(db, id)!;
  if (ownerStopped(db, id)) return { matter_id: id, mode: "silent", delivery: "", reason: "owner_stopped" };
  const question = input.question?.trim() ?? "";
  const text = [input.text.trim(), question].filter(Boolean).join("\n");
  // 在向主人要东西，就是要他现在处理，不能降进简报。
  const asksOwnerNow = question !== "" || (input.askedRefs ?? []).length > 0;
  // 大纲 §3：非执行类观察事项宁进简报不乱推；但主人自己交代的事、以及玄武已派出去执行的任务做完/失败后，必须允许直接推送汇报结果。
  const canPushWithoutAction = matter.origin_kind === "owner_chat" || matterHasExecutionIssue(db, id);
  if (input.mode === "push" && input.actor !== "fallback" && !(input.ownerAction ?? "").trim() && !asksOwnerNow && !canPushWithoutAction) {
    const downgraded = deliverMatter(db, { ...input, mode: "brief" });
    return { ...downgraded, downgraded_from: "push", reason: "push needs owner_action (what the owner must do now); recorded for the brief instead" };
  }
  if (input.mode !== "silent" && text === "") throw new Error("text is required unless mode is silent");
  const key = `delivered:${id}:${input.now.toISOString()}:${crypto.randomUUID().slice(0, 8)}`;
  let delivery = "";
  if (input.mode === "push") {
    delivery = sendContactMessage(db, {
      kind: "pi_user_notice", text, urgent: matter.origin_kind === "owner_chat", idempotencyKey: `matter:${key}`, summary: text.slice(0, 200),
      projectID: matter.project_id, payload: { matter_id: id, source: "pi_main" }, now: input.now
    }).status;
  }
  appendMatterEvent(db, { matterId: id, kind: "delivered", dedupeKey: key, payload: { mode: input.mode, text, actor: input.actor, delivery, ...askedPayload(input.askedRefs) }, now: input.now });
  return { matter_id: id, mode: input.mode, delivery, ...(question ? { question_added: question } : {}) };
}

function askedPayload(refs: string[] = []): { asked_refs?: string[] } {
  return refs.length > 0 ? { asked_refs: refs } : {};
}

type CloseRequirement = { asked: string; evidence: string; met: boolean };

function closeMatter(db: RunnerDatabase, input: {
  matterId: number; summary: string; evidenceRefs: string[]; requirements: CloseRequirement[]; actor: string; now: Date; deferred: boolean; change: StatusChange;
}) {
  // 大纲 §3：宁不结案不乱判。逐条对照发起人要的东西，有一条没达到或没有证据就不结案。
  const unmet = input.requirements.filter((item) => !item.met || !item.evidence.trim());
  if (unmet.length > 0) {
    throw new Error(`not closed: ${unmet.map((item) => item.asked).join("; ")} not shown done. Use matter_redispatch for the missing work or matter_ask_user.`);
  }
  if (input.deferred) return deferClose(db, input.matterId, input.actor, input.now);
  const matter = setMatterStatus(db, input.matterId, "done", input.now, input.change);
  appendMatterEvent(db, {
    matterId: matter.id, kind: "closed", dedupeKey: `closed:${matter.id}:${input.now.toISOString()}`,
    payload: { summary: input.summary, evidence_refs: input.evidenceRefs, requirements: input.requirements, actor: input.actor }, now: input.now
  });
  return { matter_id: matter.id, status: matter.status };
}

const ACTIVE_REDISPATCH_BLOCK_STATUSES = new Set(["triage", "todo", "in_progress"]);

export function redispatchMatter(db: RunnerDatabase, input: {
  matterId: number; instruction: string; actor: string; now: Date; onIssueEnqueued?: (projectId: string) => void; change?: StatusChange;
}) {
  const id = resolveMatterId(db, input.matterId);
  if (!input.change?.reopen && isClosedStatus(getMatter(db, id)?.status)) throw new Error("this matter is already closed; only the owner can ask for more work on it");
  const view = readMatterView(db, id);
  if (!view) throw new Error(`matter ${id} not found`);
  const instruction = input.instruction.trim();
  if (!instruction) throw new Error("redispatch instruction is required");
  if (needsOwnerGoAhead(db, id)) throw new Error("nothing has been dispatched for this matter yet; use dispatch_start, which asks the owner first");
  const sourceIssue = latestExecutionIssue(db, view);
  const projectId = sourceIssue?.project_id || view.project_id;
  if (!projectId || !getProject(db, projectId)) {
    throw new Error("cannot redispatch: no project found for this matter; use matter_ask_user instead");
  }
  // M2.8：验收通过、正在等结论的 issue，大脑判断没达到原意时由原执行者在同一个会话里接着改（回合结束后由主 Pi 回合执行），不另建 issue。
  const held = heldIssuesOfMatter(db, id)[0];
  if (held === undefined && sourceIssue && ACTIVE_REDISPATCH_BLOCK_STATUSES.has(sourceIssue.status)) {
    throw new Error(
      `cannot redispatch: execution issue #${sourceIssue.id} is still ${sourceIssue.status} (not finished or failed); wait for it or use matter_deliver / matter_ask_user instead`
    );
  }
  if (!claimRedispatch(db, id, input.now)) {
    throw new Error(`redispatch limit reached (${MATTER_REDISPATCH_LIMIT}/${MATTER_REDISPATCH_LIMIT}); use matter_ask_user to ask the owner`);
  }
  if (held !== undefined) {
    setMatterStatus(db, id, "in_progress", input.now, input.change);
    appendMatterEvent(db, {
      matterId: id, kind: "redispatched", dedupeKey: `redispatched:${id}:same_issue:${held}:${input.now.toISOString()}`,
      payload: { mode: "same_issue", issue_id: held, project_id: projectId, instruction, actor: input.actor }, now: input.now
    });
    return { matter_id: id, issue_id: held, mode: "same_issue" as const, project_id: projectId, redispatch_count: getMatter(db, id)!.redispatch_count, status: "in_progress" as const };
  }
  const issue = createIssue(db, {
    title: clipRunes(`补派：${sourceIssue?.title || view.title}`, ISSUE_TITLE_MAX_RUNES),
    description: buildRedispatchDescription(view, sourceIssue, instruction),
    status: "triage",
    project_id: projectId,
    ...(sourceIssue?.agent_profile_id ? { agent_profile_id: sourceIssue.agent_profile_id } : {}),
    ...(sourceIssue?.source_turn_id ? { source_turn_id: sourceIssue.source_turn_id } : {})
  });
  enqueueIssue(db, issue.id);
  linkEntity(db, { matterId: id, entityType: "issue", entityId: issue.id, role: "execution", now: input.now });
  setMatterStatus(db, id, "in_progress", input.now, input.change);
  appendMatterEvent(db, {
    matterId: id,
    kind: "redispatched",
    dedupeKey: `redispatched:${id}:issue:${issue.id}`,
    payload: { issue_id: issue.id, previous_issue_id: sourceIssue?.id ?? 0, project_id: projectId, instruction, actor: input.actor },
    now: input.now
  });
  input.onIssueEnqueued?.(projectId);
  return {
    matter_id: id,
    issue_id: issue.id,
    project_id: projectId,
    previous_issue_id: sourceIssue?.id ?? 0,
    redispatch_count: getMatter(db, id)!.redispatch_count,
    status: "in_progress" as const
  };
}

function latestExecutionIssue(db: RunnerDatabase, view: MatterView): Issue | null {
  for (let i = view.links.length - 1; i >= 0; i--) {
    const link = view.links[i]!;
    if (link.role !== "execution" || link.entity_type !== "issue") continue;
    const issue = getIssue(db, Number(link.entity_id));
    if (issue) return issue;
  }
  return null;
}

function buildRedispatchDescription(view: MatterView, sourceIssue: Issue | null, instruction: string): string {
  const parts: string[] = [];
  if (view.intents.length > 0) {
    parts.push("## 原始意图（不可改）");
    for (const intent of view.intents) {
      const label = intent.kind === "owner_amendment" ? "主人补充" : `发起人（${intent.requester}）原话`;
      parts.push(`- ${label}：${intent.raw_quote}`);
      if (intent.done_criteria.length > 0) parts.push(`  完成标准：${intent.done_criteria.join("；")}`);
    }
  }
  if (sourceIssue) {
    parts.push(`## 原执行任务\n- #${sourceIssue.id} ${sourceIssue.title}（${sourceIssue.status}）`);
  }
  parts.push(`## 未满足项与本次补派要求\n${instruction}`);
  return parts.join("\n\n");
}

function clipRunes(text: string, maxRunes: number): string {
  const runes = Array.from(text.trim());
  return runes.length > maxRunes ? `${runes.slice(0, maxRunes - 1).join("")}…` : runes.join("");
}

export function askUser(db: RunnerDatabase, input: { matterId: number; question: string; askedRefs?: string[]; actor: string; now: Date; change?: StatusChange }) {
  const matter = setMatterStatus(db, input.matterId, "waiting_user", input.now, input.change);
  const question = input.question.trim();
  const delivery = sendContactMessage(db, {
    kind: "pi_user_notice", text: question, idempotencyKey: `matter:ask:${matter.id}:${input.now.toISOString()}`,
    summary: question.slice(0, 200), projectID: matter.project_id, payload: { matter_id: matter.id, source: "pi_main", needs_user: true }, now: input.now
  }).status;
  appendMatterEvent(db, {
    matterId: matter.id, kind: "asked_user", dedupeKey: `asked_user:${matter.id}:${input.now.toISOString()}`,
    payload: { question, actor: input.actor, delivery, ...askedPayload(input.askedRefs) }, now: input.now
  });
  return { matter_id: matter.id, status: matter.status, delivery };
}

function setStatus(db: RunnerDatabase, input: { matterId: number; status: MatterStatus; reason: string; actor: string; now: Date; person?: string; topic?: string; followUpAfter?: string; change?: StatusChange }) {
  const person = input.status === "waiting_others" && input.person ? resolveWaitingPerson(db, input.person) : undefined;
  if (person === null) throw new MatterError("waiting person must match one known contact");
  const due = input.followUpAfter ? Date.parse(input.followUpAfter) : null;
  if (due !== null && (!Number.isFinite(due) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(input.followUpAfter!))) {
    throw new MatterError("follow_up_after must be an ISO time with a time zone");
  }
  return db.transaction(() => {
    const matter = setMatterStatus(db, input.matterId, input.status, input.now, input.change);
    if (matter.status === "waiting_others") db.sqlite.run(`
      update matters set waiting_person_key = coalesce(?, waiting_person_key),
        waiting_topic = coalesce(?, waiting_topic), follow_up_after = coalesce(?, follow_up_after) where id = ?
    `, [person ?? null, input.topic?.trim() ?? null, due === null ? null : new Date(due).toISOString(), matter.id]);
    appendMatterEvent(db, {
      matterId: matter.id, kind: "status_set", dedupeKey: `status_set:${matter.id}:${input.status}:${input.now.toISOString()}`,
      payload: { status: input.status, reason: input.reason, actor: input.actor }, now: input.now
    });
    return { matter_id: matter.id, status: matter.status };
  }).immediate();
}

function mergeAndRecord(db: RunnerDatabase, input: { from: number; into: number; reason: string; actor: string; now: Date }) {
  const from = resolveMatterId(db, input.from);
  const matter = mergeSettledMatter(db, from, input.into, input.now);
  appendMatterEvent(db, {
    matterId: matter.id, kind: "merged", dedupeKey: `merged:${from}:${matter.id}`,
    payload: { from, reason: input.reason, actor: input.actor }, now: input.now
  });
  return { matter_id: matter.id, merged_from: from };
}

function tool<T extends TSchema>(name: string, description: string, parameters: T, run: (input: Static<T>) => unknown): ToolDefinition<T> {
  return {
    name, label: name, description, parameters,
    async execute(_toolCallID, input) {
      const details = await run(input as Static<T>);
      return result(details);
    }
  };
}

function result(details: unknown): AgentToolResult<unknown> {
  return { content: [{ text: formatModelVisibleToolOutput(details, { source: "tool_output" }), type: "text" }], details };
}
