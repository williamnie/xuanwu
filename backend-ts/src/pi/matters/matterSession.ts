/**
 * ADR-XW-0104：一件事一段会话。
 *
 * 每件 Matter 有自己的一段 Pi 会话，从头用到尾：新消息、验收结果、主人的补充、批准后的执行结果，都是这段会话里的下一条消息，
 * 模型记得自己前面查过什么、做到哪一步。各件事互不排队，同时最多跑 MATTER_SESSIONS_PARALLEL 件；同一件事同一时刻只跑一个回合。
 *
 * 一个回合的收尾只有三种：
 * - 做了决定（写了 MATTER_DECISION_EVENT_KINDS 里的事件）：看过的待决事件结掉；
 * - 在等主人批准：回合结束，待决事件留着不结，动作有结果时（matterActionResults.ts）再叫醒；
 * - 什么也没做：在同一段会话里提醒一次，还是没有就按保守默认收尾，告诉主人，不会悄悄没了下文。
 * 结掉的事不开回合；还要人看的新变化会先把它重新打开（matterStore.ts 的 appendMatterEvent）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { bt } from "../../i18n/text.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { errorMessage } from "../../util/values.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { openActions } from "../actions/actionReturns.ts";
import { runBrainBackgroundTurn } from "../brain/brainTurn.ts";
import { markCompletionReplyPredraftSeen, predraftedCompletionReply } from "../issues/completionReply.ts";
import { DISPATCH_PROPOSED_EVENT, MATTER_ENTRUSTED_EVENT, proposeEntrustedIssue } from "./entrustedMatter.ts";
import { MATTER_ACTION_RESULT_EVENT, raiseMatterActionResults } from "./matterActionResults.ts";
import { MATTER_AMENDED_EVENT, MATTER_TAKE_ON_EVENT } from "./matterEventKinds.ts";
import { heldFingerprint } from "./matterHeldAcceptance.ts";
import { ISSUE_FAILED_EVENT } from "./matterIssueEvents.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { lookupQuestion, noteMatterLookup } from "./matterLookups.ts";
import { PROJECT_SIGNAL_EVENT } from "./matterProjectSignals.ts";
import { heldPredrafts, MATTER_NUDGE, matterPrompt } from "./matterPrompt.ts";
import { answeredByOwner } from "./matterOwnerAnswers.ts";
import { canResumeSession, matterConversationId, matterSession, saveMatterSession } from "./matterSessionStore.ts";
import {
  appendMatterEvent, getMatter, isClosedStatus, pendingMatterEvents, readMatterView, resolveMatterId, runningMatterIds, setMatterStatus, settleMatterEvent, type MatterEvent, type MatterStatus
} from "./matterStore.ts";
import { askUser, deliverMatter, MATTER_DECISION_EVENT_KINDS, MATTER_TOOL_NAMES } from "./matterTools.ts";
import { activeMatterTurns } from "./matterTurns.ts";

export const MATTER_SESSIONS_PARALLEL = 3;
export const MATTER_TURN_TIMEOUT_MS = 900_000;
export const MATTER_AWAITING_APPROVAL_EVENT = "awaiting_approval";
/** 这一回合把活交给了执行者（或正等主人点头派出去）：没打开的东西由执行者接着查。 */
const HANDED_ON_EVENT_KINDS = ["redispatched", "owner_dispatched", DISPATCH_PROPOSED_EVENT] as const;
/** 验收通过时后台正在写给对方的回复（模型最长 30 秒，见 predraftCompletionReply）：等它写好再叫醒，结果和回复一次说完。 */
const PREDRAFT_WAIT_MS = 40_000;

export type MatterTurn = { signal?: AbortSignal; matterId: number; conversationId: string; onIssueEnqueued?: (projectId: string) => void };
/** 往这件事的会话里说一句，让模型办到它停下来。可在测试里替换。 */
export type MatterDecide = (db: RunnerDatabase, prompt: string, turn: MatterTurn) => Promise<void>;
/** 执行环境：派出去的活要马上开工、让原执行者接着改（runner/brainAcceptance.ts）时要用。 */
export type MatterRuntime = {
  bus?: Pick<EventBus, "publish">; providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>; onIssueEnqueued?: (projectId: string) => void;
};
export type MatterRunOptions = {
  now?: Date;
  decide?: MatterDecide;
  runtime?: MatterRuntime;
};
export type MatterRunResult = {
  status: "skipped" | "ran" | "failed"; reason: string; decided: number; fallback: number;
  /** 停下来等主人批准的事项数。 */
  waiting: number;
  /** 回合后按大脑结论落到 issue 上的结果（有才带）。 */
  acceptance?: { accepted: number[]; reworked: number[]; failed: Array<{ issue_id: number; error: string }> };
};
type TurnOutcome = { decided: number; fallback: number; waiting: number; failure: string };
type ReadyMatter = { matterId: number; events: MatterEvent[]; fresh: MatterEvent[] };

let applyingVerdicts: Promise<unknown> = Promise.resolve();

/** 叫醒所有该办的事，等它们各自停下来。可以并发调用：正在跑的事不会重复开回合。 */
export async function runMatterSessions(db: RunnerDatabase, options: MatterRunOptions = {}): Promise<MatterRunResult> {
  const now = options.now ?? new Date();
  raiseMatterActionResults(db, now);
  const running = activeMatterTurns(db);
  let { ready, reason, occupied } = readyMatters(db, now);
  const idle = () => ready.filter((item) => !occupied.has(item.matterId)).slice(0, Math.max(0, MATTER_SESSIONS_PARALLEL - running.size));
  if (idle().length > 0) {
    // 分拣刚出的卡片、任务先挂到事项上，模型才看得到，不会对同一条消息再起草一遍；挂靠时也可能发现事情已经了结。
    syncMatterLinks(db, { now });
    ({ ready, reason, occupied } = readyMatters(db, now));
  }
  const starting = idle();
  for (const { matterId } of starting) running.set(matterId, new AbortController());
  const outcomes = await Promise.all(starting.map(async (item) => {
    try { return await runMatterTurn(db, item, now, options); }
    finally {
      running.delete(item.matterId);
      // 办的过程中刚结掉的事、刚推给主人的话，让开着的页面马上看到。
      options.runtime?.bus?.publish({ type: "matter.updated", payload: JSON.stringify({ matter_id: item.matterId, kind: "turn_ended" }) });
      options.runtime?.bus?.publish({ type: "app.feed_changed" });
    }
  }));
  const failures = outcomes.map((item) => item.failure).filter(Boolean);
  const result: MatterRunResult = {
    status: starting.length === 0 ? "skipped" : failures.length > 0 ? "failed" : "ran",
    reason: starting.length > 0 ? failures.join("; ") : ready.length > 0 ? "busy" : reason,
    decided: sum(outcomes, "decided"), fallback: sum(outcomes, "fallback"), waiting: sum(outcomes, "waiting")
  };
  const acceptance = await applyVerdicts(db, options.runtime);
  if (acceptance) result.acceptance = acceptance;
  return result;
}

function sum(outcomes: TurnOutcome[], key: "decided" | "fallback" | "waiting"): number {
  return outcomes.reduce((total, item) => total + item[key], 0);
}

/** 大脑对「验收通过、等结论」的 issue 下了结论（或兜底）后，把结论落到 issue 上。几件事可能同时停下，排队执行。 */
async function applyVerdicts(db: RunnerDatabase, runtime: MatterRuntime | undefined): Promise<MatterRunResult["acceptance"]> {
  const run = applyingVerdicts.then(async () => {
    const { applyBrainAcceptanceVerdicts } = await import("../../runner/brainAcceptance.ts");
    return applyBrainAcceptanceVerdicts({ database: db, bus: runtime?.bus, providers: runtime?.providers });
  });
  applyingVerdicts = run.catch(() => undefined);
  try {
    const applied = await run;
    for (const failure of applied.failed) console.warn(JSON.stringify({ event: "brain_acceptance_apply_failed", ...failure }));
    return applied.accepted.length + applied.reworked.length + applied.failed.length > 0 ? applied : undefined;
  } catch (error) {
    console.warn("[matters] applying brain acceptance verdicts failed:", errorMessage(error));
    return undefined;
  }
}

/**
 * 有没看过的事件就办，不再攒时间窗：同事的话说没说完，分拣前 Jev 已经判断过（pi/inbox/triagePacing.ts），连着发的几条已并成一段；
 * 回合跑着的时候又来的，留到这段会话的下一个回合一起看。
 */
function readyMatters(db: RunnerDatabase, now: Date) {
  const occupied = runningMatterIds(db);
  const groups = new Map<number, MatterEvent[]>();
  for (const event of dropSettledDraftCreatedEvents(db, pendingMatterEvents(db, 500), now)) {
    groups.set(event.matter_id, [...(groups.get(event.matter_id) ?? []), event]);
  }
  const waiting: ReadyMatter[] = [];
  for (const [matterId, events] of groups) {
    if (occupied.has(matterId)) {
      waiting.push({ matterId, events, fresh: events });
      continue;
    }
    const fresh = freshEvents(db, matterId, events);
    if (isClosedStatus(getMatter(db, matterId)?.status)) {
      // 这条规则之前留下的：事情早结了，待决事件还挂着。了结它，不再叫醒。
      for (const event of events) settleMatterEvent(db, event.id, "decided", now);
    } else if (fresh.length > 0) waiting.push({ matterId, events, fresh });
  }
  const ready = waiting.filter(({ fresh }) => !fresh.every((event) => predraftInFlight(db, event, now)));
  return { ready, occupied, reason: waiting.length > 0 ? "predraft" : "idle" };
}

/**
 * 这一回合要说给会话听的变化：只有它没看过的。看过还没结的，说明在等主人批准，结果到了只说结果，不把旧消息再讲一遍。
 * 两种情况要从头说：会话文件没了；没有新变化、也没有动作在等（上次跑到一半服务停了，或动作记录被清掉），不然会一直卡着。
 */
function freshEvents(db: RunnerDatabase, matterId: number, events: MatterEvent[]): MatterEvent[] {
  const session = matterSession(db, matterId);
  const unseen = events.filter((event) => event.id > session.seen_event_id);
  if (openActions(db, matterConversationId(matterId)).length > 0) return unseen;
  return !canResumeSession(session) || unseen.length === 0 ? events : unseen;
}

function predraftInFlight(db: RunnerDatabase, event: MatterEvent, now: Date): boolean {
  if (event.kind !== "issue_accepted" || now.getTime() - Date.parse(event.created_at) >= PREDRAFT_WAIT_MS) return false;
  const issueId = Number(event.payload.issue_id);
  const issue = Number.isSafeInteger(issueId) && issueId > 0 ? getIssue(db, issueId) : null;
  const fingerprint = issue?.source_turn_id.startsWith("inbox_chat:") ? heldFingerprint(db, issue.id) : null;
  return Boolean(fingerprint) && predraftedCompletionReply(db, issue!.id, fingerprint!) === null;
}

async function runMatterTurn(db: RunnerDatabase, item: ReadyMatter, now: Date, options: MatterRunOptions): Promise<TurnOutcome> {
  const { matterId, events, fresh } = item;
  const view = readMatterView(db, matterId)!;
  const predrafts = heldPredrafts(db, view);
  const signal = activeMatterTurns(db).get(matterId)!.signal;
  const turn: MatterTurn = { signal, matterId, conversationId: matterConversationId(matterId), onIssueEnqueued: options.runtime?.onIssueEnqueued };
  const since = new Date(now.getTime() - 1).toISOString();
  const session = matterSession(db, matterId);
  const decide = options.decide ?? sayToMatterSession;
  const settled = () => decisionSince(db, matterId, since) || openActions(db, turn.conversationId, since).length > 0;
  saveMatterSession(db, matterId, { seen_event_id: events.at(-1)!.id }, now);
  let failure = "";
  try {
    await decide(db, matterPrompt(db, view, fresh, canResumeSession(session)), turn);
    if (!signal.aborted && !settled() && !isClosedStatus(getMatter(db, resolveMatterId(db, matterId))?.status)) await decide(db, MATTER_NUDGE, turn);
  } catch (error) {
    failure = errorMessage(error);
  }
  // 叫停的回合即使迟到，也不能补问、建兜底任务或重复催办。
  if (signal.aborted) return { decided: 0, fallback: 0, waiting: 0, failure: "" };
  const current = resolveMatterId(db, matterId);
  for (const actionId of openActions(db, turn.conversationId, since)) {
    appendMatterEvent(db, { matterId: current, kind: MATTER_AWAITING_APPROVAL_EVENT, dedupeKey: `${MATTER_AWAITING_APPROVAL_EVENT}:${actionId}`,
      payload: { action_id: actionId, action_type: getPiAction(db, actionId)?.action_type ?? "" } });
  }
  const answered = answeredByOwner(db, current);
  const outcome: TurnOutcome = { decided: 0, fallback: 0, waiting: 0, failure };
  if (decisionSince(db, matterId, since)) {
    // 大脑这一回合真的对这件事做了决定，才算看过等结论 issue 的预起草回复；兜底收尾的不算，放行后照常唤醒它提这份回复。
    for (const { issueId, fingerprint } of predrafts) markCompletionReplyPredraftSeen(db, issueId, fingerprint);
    for (const event of events) if (settleMatterEvent(db, event.id, "decided")) outcome.decided += 1;
  } else if (openActions(db, turn.conversationId).length > 0) {
    outcome.waiting = 1;
  } else {
    for (const event of events) {
      if (!isPending(db, event.id)) continue;
      if (!isClosedStatus(getMatter(db, current)?.status)) applyFallback(db, event);
      if (settleMatterEvent(db, event.id, "fallback")) outcome.fallback += 1;
    }
  }
  if (outcome.waiting === 0 && !answered) askAboutFailedLookups(db, current, since);
  closeAgain(db, current, events);
  return outcome;
}

/** 结掉的事被一个新变化重新打开、这一回合只是看过或交代了一声，没有别的要办：回到原来结掉的状态，不留在没办完的里面。 */
function closeAgain(db: RunnerDatabase, matterId: number, events: MatterEvent[]): void {
  const before = events.filter((event) => event.kind !== MATTER_AMENDED_EVENT).map((event) => event.payload.reopened_from as MatterStatus | undefined).find(isClosedStatus);
  if (!before || getMatter(db, matterId)?.status !== "open") return;
  const busy = db.sqlite.query(`
    select 1 from matter_events where matter_id = ?1 and needs_decision = 1 and decision_outcome = 'pending'
    union all select 1 from matter_links l join issues i on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
      where l.matter_id = ?1 and i.status in ('triage', 'todo', 'in_progress') limit 1
  `).get(matterId);
  if (busy || openActions(db, matterConversationId(matterId)).length > 0) return;
  setMatterStatus(db, matterId, before, new Date(), { turn: "self" });
}

/** 别人给的东西没打开，这一回合又没跟主人说：程序替它问一次。结了案、主人已经自己回了对方，或活已经派给别人去做的不问。 */
function askAboutFailedLookups(db: RunnerDatabase, matterId: number, since: string): void {
  if (isClosedStatus(getMatter(db, matterId)?.status ?? "done")) return;
  if (decisionSince(db, matterId, since, HANDED_ON_EVENT_KINDS)) return;
  const { question, refs } = lookupQuestion(db, matterId);
  if (question) askUser(db, { matterId, question, askedRefs: refs, actor: "program", now: new Date() });
}

/** 线上的 decide：接着这件事的会话说。 */
export const sayToMatterSession: MatterDecide = async (db, prompt, turn) => {
  await runBrainBackgroundTurn(db, {
    prompt, signal: turn.signal, purpose: "matter", timeoutMs: MATTER_TURN_TIMEOUT_MS, requiredTools: MATTER_TOOL_NAMES, onIssueEnqueued: turn.onIssueEnqueued,
    onToolEnd: (finished) => noteMatterLookup(db, turn.matterId, finished),
    session: {
      conversationId: turn.conversationId, file: matterSession(db, turn.matterId).session_file,
      onOpen: (file) => saveMatterSession(db, turn.matterId, { session_file: file })
    }
  });
};

function dropSettledDraftCreatedEvents(db: RunnerDatabase, events: MatterEvent[], now: Date): MatterEvent[] {
  return events.filter((event) => {
    if (event.kind !== "draft_created") return true;
    const draftId = typeof event.payload.draft_id === "string" ? event.payload.draft_id.trim() : "";
    if (!draftId || !isDraftAlreadyHandled(db, draftId)) return true;
    settleMatterEvent(db, event.id, "decided", now);
    return false;
  });
}

function isDraftAlreadyHandled(db: RunnerDatabase, draftId: string): boolean {
  const proposal = db.sqlite.query<{ status: string }, [string]>("select status from pi_action_proposals where id = ?").get(draftId);
  if (proposal) return proposal.status !== "proposed";
  if (!/^[0-9]+$/.test(draftId)) return false;
  const draft = db.sqlite.query<{ status: string }, [number]>("select status from im_reply_drafts where id = ?").get(Number(draftId));
  return draft ? draft.status !== "pending" : false;
}

function isPending(db: RunnerDatabase, eventId: number): boolean {
  return Boolean(db.sqlite.query("select 1 from matter_events where id = ? and decision_outcome = 'pending'").get(eventId));
}

function decisionSince(db: RunnerDatabase, matterId: number, since: string, kinds: readonly string[] = MATTER_DECISION_EVENT_KINDS): boolean {
  const marks = kinds.map(() => "?").join(",");
  return Boolean(db.sqlite.query<unknown, Array<string | number>>(
    `select 1 from matter_events where matter_id = ? and created_at >= ? and kind in (${marks}) limit 1`
  ).get(resolveMatterId(db, matterId), since, ...kinds));
}

/** 保守兜底：结果直接推给主人的只有派出去的任务和主人批准过的动作，其余进简报、不结案；草稿保持过期，等下一次事实变化或主人自己处理。 */
function applyFallback(db: RunnerDatabase, event: MatterEvent): void {
  const now = new Date();
  if (event.kind === MATTER_ENTRUSTED_EVENT) {
    proposeEntrustedIssue(db, { matterId: event.matter_id, body: bt("b.pi.matters.matterSession.entrustedFallback"), now });
    return;
  }
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const title = text(event.payload.title) || readMatterView(db, event.matter_id, 1)?.title || "";
  const executed = event.payload.outcome === "completed" || event.payload.outcome === "failed" || event.payload.outcome === "interrupted";
  const summary = text(event.payload.result_summary)
    || (event.kind === ISSUE_FAILED_EVENT ? bt("b.pi.matters.matterSession.failedFallback", { id: String(event.payload.issue_id ?? ""), title, reason: text(event.payload.reason) })
    : event.kind === MATTER_TAKE_ON_EVENT ? bt("b.pi.matters.matterSession.takeOnFallback", { title })
    : event.kind === MATTER_ACTION_RESULT_EVENT ? bt(executed ? "b.pi.matters.matterSession.actionResultFallback" : "b.pi.matters.matterSession.takeOnFallback", { title })
    : event.kind === PROJECT_SIGNAL_EVENT ? text(event.payload.message) : "");
  if (!summary) return;
  const push = event.kind === "issue_accepted" || event.kind === ISSUE_FAILED_EVENT || (event.kind === MATTER_ACTION_RESULT_EVENT && executed);
  deliverMatter(db, { matterId: event.matter_id, mode: push ? "push" : "brief", text: summary, actor: "fallback", now });
}
