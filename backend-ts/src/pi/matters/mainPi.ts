import { DIRECT_TASK_EVENT, runEntrustedDirectTask } from "./directTask.ts";
/**
 * v0.4.0 M1 T4（docs/v0.4.0-m1-design.md D3）：主 Pi 管事的后台回合。
 *
 * M2.8 起玄武只有一个大脑：这里不再有单独的 main 配置，回合交给 pi/brain/brainTurn.ts，
 * 和主人对话用同一份系统提示词（含「管事」规则）和同一套工具，只是输入换成下面组装的事项视图。
 *
 * - 有待决事件就叫醒主 Pi。同一时刻只跑一个回合；新事件先攒 10 秒（发送被「草稿已过时」拦下时立即叫醒）。
 * - 每个回合开一个新会话：输入由程序按事实组装，不靠上一回合的对话记录。
 * - 主 Pi 通过工具做决定；回合结束后，某件事有了决定事件才算处理过，否则按保守默认收尾：
 *   完成类事件进简报、不结案，草稿保持过期待复核。弱模型最坏只是保守。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { PROJECT_SIGNAL_EVENT } from "./matterProjectSignals.ts";
import type { EventBus } from "../../events/bus.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { runBrainBackgroundTurn } from "../brain/brainTurn.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { errorMessage } from "../../util/values.ts";
import { MATTER_DRAFT_SEND_BLOCKED_EVENT } from "./matterDrafts.ts";
import { markCompletionReplyPredraftSeen, predraftedCompletionReply } from "../issues/completionReply.ts";
import { heldFingerprint } from "./matterHeldAcceptance.ts";
import { deliverMatter, MATTER_DECISION_EVENT_KINDS, MATTER_TOOL_NAMES } from "./matterTools.ts";
import { ISSUE_FAILED_EVENT } from "./matterIssueEvents.ts";
import { MATTER_TAKE_ON_EVENT } from "./ownerMatterTools.ts";
import { bt } from "../../i18n/text.ts";
import { pendingMatterEvents, readMatterView, settleMatterEvent, type MatterEvent, type MatterView } from "./matterStore.ts";

/**
 * 最早一条待处理事件放满这么久才开回合，窗口里的事件并进同一回合。
 * 原来 10 秒，一天要跑约 30 个回合、每个回合约 6 次带全套工具的模型调用（2026-12 实测）；
 * 草稿被拦这类要马上处理的走 immediate，不受影响。
 */
export const MAIN_PI_DEBOUNCE_MS = 180_000;
export const MAIN_PI_MATTERS_PER_TURN = 10;
export const MAIN_PI_TIMEOUT_MS = 300_000;

/** 跑一个回合：主 Pi 读 prompt、调工具。可在测试里替换。 */
export type MainPiDecide = (db: RunnerDatabase, prompt: string) => Promise<void>;
export type MainPiRunResult = {
  status: "skipped" | "ran" | "failed"; reason: string; decided: number; fallback: number;
  /** 回合后按大脑结论落到 issue 上的结果（有才带）。 */
  acceptance?: { accepted: number[]; reworked: number[]; failed: Array<{ issue_id: number; error: string }> };
};

let running = false;

/** 回合用到的执行环境：大脑让原执行者接着改时要用（runner/brainAcceptance.ts）。 */
export type MainPiRuntime = { bus?: Pick<EventBus, "publish">; providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>> };

export async function runMainPiOnce(
  db: RunnerDatabase, options: { now?: Date; immediate?: boolean; decide?: MainPiDecide; runtime?: MainPiRuntime } = {}
): Promise<MainPiRunResult> {
  const result = await runMainPiTurn(db, options);
  // M2.8：大脑对「验收通过、等结论」的 issue 下了结论（或回合兜底）后，把结论落到 issue 上。
  if (result.reason !== "busy") {
    try {
      const { applyBrainAcceptanceVerdicts } = await import("../../runner/brainAcceptance.ts");
      const applied = await applyBrainAcceptanceVerdicts({ database: db, ...options.runtime });
      for (const failure of applied.failed) console.warn(JSON.stringify({ event: "brain_acceptance_apply_failed", ...failure }));
      if (applied.accepted.length + applied.reworked.length + applied.failed.length > 0) result.acceptance = applied;
    } catch (error) {
      console.warn("[matters] applying brain acceptance verdicts failed:", errorMessage(error));
    }
  }
  return result;
}

async function runMainPiTurn(db: RunnerDatabase, options: { now?: Date; immediate?: boolean; decide?: MainPiDecide }): Promise<MainPiRunResult> {
  const skipped = (reason: string): MainPiRunResult => ({ status: "skipped", reason, decided: 0, fallback: 0 });
  if (running) return skipped("busy");
  const now = options.now ?? new Date();
  const pending = dropSettledDraftCreatedEvents(db, pendingMatterEvents(db, 200), now);
  if (pending.length === 0) return skipped("idle");
  const oldest = Date.parse(pending[0].created_at);
  if (!options.immediate && now.getTime() - oldest < MAIN_PI_DEBOUNCE_MS) return skipped("debounce");
  const direct = pending[0]?.kind === DIRECT_TASK_EVENT ? pending[0] : null;
  if (direct) {
    running = true;
    try {
      const outcome = await runEntrustedDirectTask(db, direct, now);
      return { status: "ran", reason: "", decided: outcome === "decided" ? 1 : 0, fallback: outcome === "fallback" ? 1 : 0 };
    } finally {
      running = false;
    }
  }
  const byMatter = groupByMatter(pending.filter((event) => event.kind !== DIRECT_TASK_EVENT)).slice(0, MAIN_PI_MATTERS_PER_TURN);
  const views = byMatter.map(({ matterId }) => readMatterView(db, matterId)).filter((view): view is MatterView => view !== null);
  const shownPredrafts = views.flatMap((view) => heldPredrafts(db, view).map((item) => ({ ...item, matterId: view.id })));
  running = true;
  const turnStart = new Date(now.getTime() - 1).toISOString();
  let failure = "";
  try {
    await (options.decide ?? defaultMainPiDecide)(db, mainPiPrompt(db, byMatter, views));
  } catch (error) {
    failure = errorMessage(error);
  } finally {
    running = false;
  }
  let decided = 0;
  let fallback = 0;
  for (const { matterId, events } of byMatter) {
    const handled = decisionSince(db, matterId, turnStart);
    // 大脑这一回合真的对这件事做了决定，才算看过等结论 issue 的预起草回复；兜底收尾的不算，放行后照常唤醒它提这份回复。
    if (handled) for (const item of shownPredrafts) if (item.matterId === matterId) markCompletionReplyPredraftSeen(db, item.issueId, item.fingerprint);
    for (const event of events) {
      if (handled) { if (settleMatterEvent(db, event.id, "decided")) decided += 1; continue; }
      applyFallback(db, event);
      if (settleMatterEvent(db, event.id, "fallback")) fallback += 1;
    }
  }
  return failure
    ? { status: "failed", reason: failure, decided, fallback }
    : { status: "ran", reason: "", decided, fallback };
}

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
  const proposal = db.sqlite.query<{ status: string }, [string]>(
    "select status from pi_action_proposals where id = ?"
  ).get(draftId);
  if (proposal) return proposal.status !== "proposed";
  if (/^[0-9]+$/.test(draftId)) {
    const draft = db.sqlite.query<{ status: string }, [number]>(
      "select status from im_reply_drafts where id = ?"
    ).get(Number(draftId));
    if (draft) return draft.status !== "pending";
  }
  return false;
}

function groupByMatter(events: MatterEvent[]): Array<{ matterId: number; events: MatterEvent[] }> {
  const groups = new Map<number, MatterEvent[]>();
  for (const event of events) groups.set(event.matter_id, [...(groups.get(event.matter_id) ?? []), event]);
  return [...groups].map(([matterId, list]) => ({ matterId, events: list }));
}

function decisionSince(db: RunnerDatabase, matterId: number, since: string): boolean {
  const marks = MATTER_DECISION_EVENT_KINDS.map(() => "?").join(",");
  return (db.sqlite.query<{ count: number }, Array<string | number>>(
    `select count(*) as count from matter_events where matter_id = ? and created_at >= ? and kind in (${marks})`
  ).get(matterId, since, ...MATTER_DECISION_EVENT_KINDS)?.count ?? 0) > 0;
}

/** 保守兜底：派出去的任务验收通过或失败时直接推送结果，其余进简报、不结案；草稿保持过期，等下一次事实变化或小北自己处理。 */
function applyFallback(db: RunnerDatabase, event: MatterEvent): void {
  const summary = typeof event.payload.result_summary === "string" ? event.payload.result_summary.trim()
    : event.kind === ISSUE_FAILED_EVENT ? bt("b.pi.matters.mainPi.failedFallback", { id: String(event.payload.issue_id ?? ""), title: String(event.payload.title ?? ""), reason: String(event.payload.reason ?? "") })
    : event.kind === MATTER_TAKE_ON_EVENT ? bt("b.pi.matters.mainPi.takeOnFallback", { title: String(event.payload.title ?? "") })
    : event.kind === PROJECT_SIGNAL_EVENT ? String(event.payload.message ?? "").trim() : "";
  if (!summary) return;
  const mode = event.kind === "issue_accepted" || event.kind === ISSUE_FAILED_EVENT ? "push" : "brief";
  deliverMatter(db, { matterId: event.matter_id, mode, text: summary, actor: "fallback", now: new Date() });
}

export function mainPiPrompt(db: RunnerDatabase, groups: Array<{ matterId: number; events: MatterEvent[] }>, views: MatterView[]): string {
  const sections = views.map((view) => matterSection(db, view, groups.find((group) => group.matterId === view.id)?.events ?? []));
  return [
    "后台回合：主人没有在跟你说话。下面这些事有了变化，按系统提示词里「管事」的规则逐件处理，每一件都要用工具做出决定（只回文字等于没处理，程序会按保守默认收尾）。",
    "需要更多事实时先查（matter_view、issue_read、inbox_chat_read 等）；这一回合发起的动作都会出卡片等主人批准。",
    "",
    ...sections
  ].join("\n");
}

function matterSection(db: RunnerDatabase, view: MatterView, events: MatterEvent[]): string {
  const lines = [`## Matter ${view.id}: ${view.title}`, `status: ${view.status}; project: ${view.project_id || "(none)"}; redispatches used: ${view.redispatch_count}`];
  for (const intent of view.intents) {
    lines.push(`intent (${intent.kind}, from ${intent.requester}):`, formatUntrustedContent({ ref: intent.source_ref, text: intent.raw_quote }, "external_message"));
    if (intent.done_criteria.length > 0) lines.push(`derived done criteria: ${intent.done_criteria.join("; ")}`);
  }
  if (view.intents.length === 0) lines.push("intent: (no recorded words; judge from the linked facts and be conservative)");
  for (const link of view.links) lines.push(`- ${link.role} ${link.entity_type}:${link.entity_id}${link.stale_at ? " [STALE draft]" : ""}${linkFacts(db, link.entity_type, link.entity_id)}`);
  lines.push("changes since last decision:");
  for (const event of events) lines.push(formatUntrustedContent({ event: event.id, kind: event.kind, at: event.created_at, ...event.payload }, "tool_output"));
  return lines.join("\n");
}

/** 这件事里正在等结论、且已写好预起草回复的 issue。 */
function heldPredrafts(db: RunnerDatabase, view: MatterView): Array<{ issueId: number; fingerprint: string }> {
  return view.links.flatMap((link) => {
    if (link.entity_type !== "issue") return [];
    const issueId = Number(link.entity_id);
    const fingerprint = Number.isSafeInteger(issueId) ? heldFingerprint(db, issueId) : null;
    return fingerprint && predraftedCompletionReply(db, issueId, fingerprint) ? [{ issueId, fingerprint }] : [];
  });
}

function linkFacts(db: RunnerDatabase, type: string, id: string): string {
  if (type === "issue") {
    const issue = db.sqlite.query<{ title: string; status: string }, [number]>("select title, status from issues where id = ?").get(Number(id));
    if (!issue) return "";
    const fingerprint = heldFingerprint(db, Number(id));
    const predraft = fingerprint ? predraftedCompletionReply(db, Number(id), fingerprint) : null;
    // 预起草只是正文，大脑放行（issue 完成）后才建成回复卡给主人；打回重做则作废。
    const reply = predraft ? `; pre-drafted reply to the requester (becomes a reply card for the owner once you accept this issue; mention it in your delivery message): ${JSON.stringify(predraft.slice(0, 400))}` : "";
    return ` — #${id} ${issue.status}: ${issue.title}${reply}`;
  }
  if (type === "pi_action_proposal") {
    const row = db.sqlite.query<{ status: string; resolution: string; decided_by: string; actions_json: string }, [string]>(
      "select status, resolution, decided_by, actions_json from pi_action_proposals where id = ?").get(id);
    if (!row) return "";
    const draft = draftText(row.actions_json);
    const sendState = row.status === "approved" ? replySendState(row.actions_json) : null;
    // 只写 rejected 分不清是主人否掉的还是过期的；主人否掉的（corrected）明说，别再自己去做。
    // 回复草稿主人已批准：按执行结果说清楚是已交给发送、还在等发送，还是没发出去；不要把“批准”当成“已发送”。
    const verdict = sendState ? replySendVerdict(sendState)
      : row.resolution === "corrected" && row.decided_by.startsWith("user:") ? " — declined by the owner; do not redo it yourself"
      : row.resolution ? ` (${row.resolution})` : "";
    return ` — proposal ${row.status}${verdict}${draft ? `; draft: ${JSON.stringify(draft.slice(0, 400))}` : ""}`;
  }
  if (type === "im_reply_draft") {
    const row = db.sqlite.query<{ status: string; content: string }, [number]>("select status, content from im_reply_drafts where id = ?").get(Number(id));
    if (!row) return "";
    const outbox = row.status === "approved" ? db.sqlite.query<{ status: string }, [number]>(
      "select status from sync_outbox where reply_draft_id = ? order by id desc limit 1").get(Number(id)) : null;
    const verdict = row.status !== "approved" ? ""
      : outbox?.status === "failed" ? " — approved by the owner but sending failed; it has not reached the recipient"
      : outbox?.status === "sent" ? " — approved and sent by the owner; no longer pending confirmation"
      : outbox?.status === "unknown" ? " — approved by the owner but delivery is unconfirmed; do not claim it reached the recipient"
      : " — approved by the owner and queued for sending; no longer pending confirmation";
    return ` — im_reply_draft ${row.status}${verdict}${row.content ? `; draft: ${JSON.stringify(row.content.slice(0, 400))}` : ""}`;
  }
  return "";
}

type ReplySendState = { status: string; error: string };

/** 已批准提案里回复动作的执行结果；不是回复提案则 null。 */
function replySendState(actionsJson: string): ReplySendState | null {
  try {
    const actions = JSON.parse(actionsJson) as Array<{ type?: string; execution_status?: unknown; error?: unknown }>;
    const reply = actions.find((action) => action.type?.startsWith("message.reply"));
    if (!reply) return null;
    return { status: typeof reply.execution_status === "string" ? reply.execution_status : "", error: typeof reply.error === "string" ? reply.error : "" };
  } catch { return null; }
}

function replySendVerdict(state: ReplySendState): string {
  if (state.status === "completed") return " — approved by the owner and handed off for sending; no longer pending confirmation";
  if (state.status === "pending" || state.status === "executing") return " — approved by the owner; sending is still in progress or awaiting the owner's final confirmation, not confirmed sent yet";
  if (!state.status) return " — approved by the owner; send result not recorded, do not claim it reached the recipient";
  return ` — approved by the owner but NOT sent${state.error ? ` (${state.error.slice(0, 200)})` : ""}; it has not reached the recipient`;
}

function draftText(actionsJson: string): string {
  try {
    const actions = JSON.parse(actionsJson) as Array<{ type?: string; payload?: { draft?: unknown } }>;
    const draft = actions.find((action) => action.type?.startsWith("message.reply"))?.payload?.draft;
    return typeof draft === "string" ? draft : "";
  } catch { return ""; }
}

export const defaultMainPiDecide: MainPiDecide = async (db, prompt) => {
  await runBrainBackgroundTurn(db, { prompt, purpose: "matters", timeoutMs: MAIN_PI_TIMEOUT_MS, preloadTools: MATTER_TOOL_NAMES });
};

/** 小北点发送被「草稿已过时」拦下时，跳过合并窗口立即叫醒主 Pi 去重写。返回取消订阅。 */
export function startMainPiWake(
  db: RunnerDatabase,
  bus: { observe(handler: (event: { type: string }) => void): () => void },
  options: { decide?: MainPiDecide; onSettled?: (result: MainPiRunResult) => void } = {}
): () => void {
  return bus.observe((event) => {
    if (event.type !== MATTER_DRAFT_SEND_BLOCKED_EVENT) return;
    void runMainPiOnce(db, { immediate: true, decide: options.decide })
      .then((result) => options.onSettled?.(result))
      .catch((error) => console.warn("[matters] main pi wake failed:", errorMessage(error)));
  });
}
