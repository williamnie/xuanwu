import { awaitedIssue, groupAwaitedReplies, resumeAwaitedIssue, type ResumedIssue } from "./awaitedIssue.ts";
import { proposalIssue } from "./triageContextParts.ts";
import { restoreExactRefsDeep } from "./exactRefs.ts";
import { applyWithdrawals, type WithdrawNotice, type WithdrawTarget } from "./inboxWithdraw.ts";
import { entrustMatter } from "../matters/entrustedMatter.ts";
import { isAwaitedArrival, matchStoppedQuery, matchWaitingMatter, recordWaitedReply } from "../matters/matterWaiting.ts";
import { actionFamily } from "../precedents/actionFamily.ts";
import { decisionFamily } from "../precedents/precedentCheck.ts";
import { appendInboxIssueFollowup, findChatActiveIssueMatter } from "./triageIssueFollowup.ts";
/**
 * TD-1 7.2 引擎校验与 7.3 结论落地。
 *
 * 校验是确定性代码（`planTriageDecisions`，纯函数）：
 *   1. schema 失败（runner 已重试一次）→ 整段一个 needs_review；
 *   2. 覆盖校验：段内每个 e ref 恰好一次；含上文 / 本人（c）或未知 ref 的结论整个无效，其段内 ref 改为 needs_review；
 *      重复出现的 ref 只算第一次；漏掉的 ref 补一个 needs_review；
 *   3. reply_draft 缺 purpose 或 draft → ignore（reason=no_concrete_ask）；
 *   4. 同一段最多 1 个 reply_draft，多出的合并为一个 needs_review；
 *   5. 单段上限：提案（回复草稿、待办、提醒、issue）5 个，记忆 5 条；
 *   6. 敏感词兜底命中时 risk 强制为 high；
 *   7. 记忆与草稿等文本经 redactSensitiveText。
 * 落地（`applyTriageDecisions`）在一个事务里写：inbox_decisions、提案、attention 条目、记忆、
 * 事件 inbox_status、会话 cursor_event_id 与 run 状态（第 8 条）。任何一步失败整体回滚。
 *
 * 所有提案 payload 都按白名单由引擎构造：模型输出里的其他字段（例如 auto_reply_enabled、issue_policy）
 * 不会进入 payload；回复目标由引擎从会话取；Inbox 来源的 action_mode 固定为 draft_only。
 */
import { attachTriageMessages, quotedOpenMatter } from "../matters/matterTriage.ts";
import { getMatter, isClosedStatus, matterForEntity, ownerStopped, resolveMatterId } from "../matters/matterStore.ts";
import { quotedOriginal } from "./quotedMessages.ts";
import { deduplicateInboxProposals, deduplicateSameChatAttentionItems } from "./proposalDedup.ts";
import { supersedeTodosOnTriageUpgrade } from "./todoSupersede.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { createInboxDecision, getInboxDecision, type InboxConclusion, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { updateInboxTriageRun, type InboxTriageRunPatch } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { INFERRED_MEMORY_SEGMENT_LIMIT } from "../memory/inferredMemory.ts";
import type { InboxTriageJob } from "./inboxScheduler.ts";
import type { TriageContext } from "./triageContext.ts";
import { TRIAGE_SCHEMA_ID, type TriageOutput, type TriageOutputDecision, type TriageOutputMemory } from "./triageSchema.ts";
import { precedentGoal, type IssueGoal } from "./issueGoal.ts";
import { assertSegmentPending, markCovered, markContext, writeMemories, basePayload, createDecisionProposal, skillFallback, proposal, resolveProject, evidenceRefs, clean, clamp01 } from "./triageApplyWrites.ts";
import { createPrecedentAskItem } from "../precedents/precedentAskItem.ts";
import { findPrecedentConflict, findUnclearDelivery } from "../precedents/precedentCheck.ts";
import { findStandingMatches } from "../precedents/standingMatch.ts";
import { createOwnSessionLinkItem } from "../ownSessions/ownSessionLinkItem.ts";
import { normalizeDecision, mergeOverflow, capMemories, finish } from "./triageApplyPlan.ts";
import { planSkillRun } from "../../skills/business/skillRun.ts";
import { bt } from "../../i18n/text.ts";

/** 7.2 第 5 条：单段提案上限。 */
export const TRIAGE_PROPOSAL_LIMIT = 5;
/** 7.2 第 5 条：单段记忆上限（与 TD-4 写入口一致）。 */
export const TRIAGE_MEMORY_LIMIT = INFERRED_MEMORY_SEGMENT_LIMIT;
/** 7.1：草稿 ≤ 2000 字。 */
export const TRIAGE_DRAFT_MAX_CHARS = 2000;
/** 7.4 第 2 条：低于该置信度的项目选择需要用户确认。 */
export const PROJECT_CONFIDENCE_THRESHOLD = 0.7;

/** 7.2 第 6 条：敏感词兜底（沿用朱雀 isSensitive 的词表，补充常见中文说法）。 */
const SENSITIVE = /钱|转账|付款|汇款|打款|代付|充值|报销|借款|收款码|银行卡|账户余额|密码|口令|验证码|私钥|助记词|删库|清空数据|删除|销毁|drop\s+(table|database)|rm\s+-rf|force[- ]push|push\s+-f|强推|password|passwd|secret|token|api[_ ]?key|credential/i;

export function isSensitiveText(...texts: (string | undefined)[]): boolean {
  return texts.some((text) => text !== undefined && SENSITIVE.test(text));
}

/** Inbox 来源的提案一律只出草稿、等用户确认（7.3；TD-0 D6）。 */
export const INBOX_SOURCE_POLICY = {
  profile: "inbox",
  action_mode: "draft_only",
  reply_policy: { auto_reply_enabled: false, require_approval_for_external_reply: true },
  issue_policy: { auto_create_triage_issue: false, auto_enqueue: false }
} as const;

const ACTIONABLE = new Set<InboxConclusion>(["reply_draft", "todo", "reminder", "triage_issue", "run_skill"]);

export type PlannedDecision = {
  conclusion: InboxConclusion;
  refs: string[];
  event_ids: number[];
  reason: string;
  purpose: string;
  risk: "low" | "high";
  self_start?: { score: number; reason: string };
  self_start_precedents?: number;
  confidence: number;
  draft?: string;
  todo?: { title: string; due_at: string };
  reminder?: { text: string; due_at: string };
  /** goal 由程序填，不取模型输出（ADR-XW-0103 §7.5） */
  issue?: { title: string; body: string; project_id: string; project_confidence: number; goal?: IssueGoal };
  skill?: { id: string; params: Record<string, string> };
  memories: TriageOutputMemory[];
  /** ADR-XW-0102：已核对过 ref 的关联会话；带了它就先问用户，不直接出提案。 */
  related_session?: { session_key: string; done: boolean; note: string };
  /** v0.4.0 T3：已核对过 ref 的事项；这条消息挂到那件事上，交给主 Pi。 */
  matter_id?: number;
  /** 模型判断对方已不需要的事，已核对过 o / m 编号。 */
  withdraw?: WithdrawTarget[];
};

export type TriagePlan = {
  decisions: PlannedDecision[];
  /** 校验中发生的修正，写进 run.output_json 便于审计与评测 */
  notes: string[];
  /** skipped：Jev 预分类判为闲聊，整段 ignore，未调用分拣模型（TD-1 第 9 节） */
  status: "applied" | "invalid" | "skipped";
};

type PlanContext = Pick<TriageContext, "triage_refs" | "segment"> & Partial<Pick<TriageContext, "own_sessions" | "matters" | "open_items" | "blocks">>;

/** 7.2 第 1–6 条的确定性校验。`output=null` 表示 schema 两次校验都失败。 */
export function planTriageDecisions(
  output: TriageOutput | null, context: PlanContext, options: { invalidReason?: string; truncatedCount?: number } = {}
): TriagePlan {
  const notes: string[] = [];
  const triageRefs = context.triage_refs;
  const triageSet = new Set(triageRefs);
  const messages = new Map(context.segment.map((item) => [item.ref, item]));
  const idOf = (ref: string) => messages.get(ref)?.event_id ?? Number(ref.slice(1));
  const make = (conclusion: InboxConclusion, refs: string[], reason: string, source?: TriageOutputDecision): PlannedDecision => ({
    conclusion, refs, event_ids: refs.map(idOf), reason, purpose: "", risk: source?.risk === "high" ? "high" : "low",
    confidence: clamp01(source?.confidence ?? 0), memories: []
  });

  if (output === null) {
    notes.push(`invalid_output: ${options.invalidReason ?? "schema validation failed"}`);
    const decisions = triageRefs.length ? [make("needs_review", [...triageRefs], "invalid_output")] : [];
    return finish({ decisions, notes, status: "invalid" }, messages, options.truncatedCount ?? 0);
  }

  const covered = new Set<string>();
  const planned: PlannedDecision[] = [];
  output.decisions.forEach((decision, index) => {
    const refs = [...new Set(decision.event_refs.map((ref) => ref.trim()).filter(Boolean))];
    const invalid = refs.filter((ref) => !triageSet.has(ref));
    const fresh = refs.filter((ref) => triageSet.has(ref) && !covered.has(ref));
    const duplicated = refs.filter((ref) => triageSet.has(ref) && covered.has(ref));
    if (duplicated.length) notes.push(`decision ${index}: refs already covered by an earlier decision: ${duplicated.join(",")}`);
    if (invalid.length) {
      notes.push(`decision ${index}: invalid refs ${invalid.join(",")}; decision discarded`);
      if (fresh.length) {
        fresh.forEach((ref) => covered.add(ref));
        planned.push(make("needs_review", fresh, `invalid_ref:${invalid.join(",")}`, decision));
      }
      return;
    }
    // 一条消息里有几件同样的事（例如两个分支）：同一个技能按不同参数各办一次。
    if (fresh.length === 0 && invalid.length === 0 && repeatsSkill(decision, duplicated, planned)) {
      planned.push(normalizeDecision(make("run_skill", duplicated, clean(decision.reason), decision), decision, index, notes));
      return;
    }
    if (fresh.length === 0) { notes.push(`decision ${index}: no uncovered refs; dropped`); return; }
    fresh.forEach((ref) => covered.add(ref));
    if (decision.conclusion === "ignore" && decision.reason === "resolved_elsewhere" && !context.blocks?.cross_chat_replies) {
      planned.push(make("needs_review", fresh, "missing_cross_chat_reply", decision));
      return;
    }
    const normalized = normalizeDecision(make(decision.conclusion as InboxConclusion, fresh, clean(decision.reason), decision), decision, index, notes);
    planned.push(withWithdraw(withMatter(withRelatedSession(normalized, decision, context.own_sessions ?? [], index, notes), decision, context.matters ?? [], index, notes),
      decision, context, index, notes));
  });

  // 模型漏标的截图/文件多半是旁边那件事的证据：并进同一发送人最近的可办结论，跟着工单或草稿走，不当碎片丢掉。
  const missing = triageRefs.filter((ref) => !covered.has(ref) && !attachMissedMedia(ref, context.segment, planned, idOf, notes));
  if (missing.length) {
    const hasNormalDecision = planned.some((item) => item.conclusion !== "needs_review");
    const trivialMissing = hasNormalDecision && missing.every((ref) => isTrivialUncoveredFragment(messages.get(ref)?.text ?? ""));
    if (trivialMissing) {
      notes.push(`not covered (fragment ignored): ${missing.join(",")}`);
      planned.push(make("ignore", missing, "not_covered_fragment"));
    } else {
      notes.push(`not covered: ${missing.join(",")}`);
      planned.push(make("needs_review", missing, "not_covered"));
    }
  }

  let decisions = mergeOverflow(planned, (decision) => decision.conclusion === "reply_draft", 1, "multiple_reply_drafts", notes, make);
  decisions = mergeOverflow(decisions, (decision) => ACTIONABLE.has(decision.conclusion), TRIAGE_PROPOSAL_LIMIT, "proposal_limit", notes, make);
  capMemories(decisions, notes);
  return finish({ decisions, notes, status: "applied" }, messages, options.truncatedCount ?? 0);
}

const MEDIA_PLACEHOLDER = /^\[(图片|图片消息|表情|语音|视频|动画表情|贴纸|撤回了一条消息)\]$/;
const ACTIONABLE_FRAGMENT = /[?？]|https?:\/\/|麻烦|帮忙|请|改|修|发|上线|部署|合并|查|看下|看看|确认|回复|同步|处理|加一下|搞一下|测一下|提审|白屏|报错|bug/i;

const EVIDENCE_CARRIERS = new Set<InboxConclusion>([...ACTIONABLE, "direct_task"]);

/** 漏标的媒体消息并进同一发送人最近（优先在它之前）的可办结论；并上了返回 true。 */
function attachMissedMedia(
  ref: string, segment: PlanContext["segment"], planned: PlannedDecision[], idOf: (ref: string) => number, notes: string[]
): boolean {
  const index = segment.findIndex((item) => item.ref === ref);
  const message = segment[index];
  if (!message) return false;
  const text = message.text.replace(/\s+/g, " ").trim();
  if (!message.has_attachments && !MEDIA_PLACEHOLDER.test(text)) return false;
  const position = (decision: PlannedDecision) => {
    let best = Number.POSITIVE_INFINITY;
    for (const [i, item] of segment.entries()) {
      if (item.sender_key !== message.sender_key || !decision.refs.includes(item.ref)) continue;
      // 之前的结论优先：距离为正数；之后的结论加一个大偏移排在后面。
      const distance = i < index ? index - i : (i - index) + segment.length;
      best = Math.min(best, distance);
    }
    return best;
  };
  let target: PlannedDecision | undefined;
  let targetDistance = Number.POSITIVE_INFINITY;
  for (const decision of planned) {
    if (!EVIDENCE_CARRIERS.has(decision.conclusion)) continue;
    const distance = position(decision);
    if (distance < targetDistance) { target = decision; targetDistance = distance; }
  }
  if (!target) return false;
  target.refs.push(ref);
  target.event_ids.push(idOf(ref));
  notes.push(`not covered media ${ref} attached to ${target.conclusion} ${target.refs[0]}`);
  return true;
}

/** 段内已有正常结论时，模型漏标的纯媒体占位或极短无诉求碎片消息不硬弹人工复核卡。 */
function isTrivialUncoveredFragment(text: string): boolean {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed || MEDIA_PLACEHOLDER.test(trimmed)) return true;
  if (Array.from(trimmed).length > 12) return false;
  if (isSensitiveText(trimmed) || ACTIONABLE_FRAGMENT.test(trimmed)) return false;
  return true;
}

function repeatsSkill(decision: TriageOutputDecision, refs: string[], planned: PlannedDecision[]): boolean {
  if (decision.conclusion !== "run_skill" || refs.length === 0) return false;
  const params = (value: unknown) => JSON.stringify(Object.entries(value ?? {}).sort());
  const same = planned.filter((item) => item.conclusion === "run_skill" && item.skill?.id === clean(decision.skill?.id) && refs.every((ref) => item.refs.includes(ref)));
  return same.length > 0 && same.every((item) => params(item.skill!.params) !== params(decision.skill?.params));
}

const SESSION_LINKABLE = new Set<InboxConclusion>(["triage_issue", "reply_draft", "run_skill"]);

/** 只接受本次上下文里真的给出过的 s 编号；结论被降级成别的类型时丢掉关联。 */
function withRelatedSession(
  planned: PlannedDecision, source: TriageOutputDecision, refs: { ref: string; session_key: string }[], index: number, notes: string[]
): PlannedDecision {
  const related = source.related_session;
  if (!related) return planned;
  const match = refs.find((item) => item.ref === related.ref.trim());
  if (!match || !SESSION_LINKABLE.has(planned.conclusion)) {
    notes.push(`decision ${index}: related_session ${related.ref} ${match ? `not allowed on ${planned.conclusion}` : "not in context"}; dropped`);
    return planned;
  }
  return { ...planned, related_session: { session_key: match.session_key, done: related.done, note: clean(related.note).slice(0, 300) } };
}

/** 只接受本次上下文里给出过的 m 编号。 */
function withMatter(planned: PlannedDecision, source: TriageOutputDecision, refs: { ref: string; matter_id: number }[], index: number, notes: string[]): PlannedDecision {
  const ref = source.matter?.ref.trim();
  if (!ref) return planned;
  const match = refs.find((item) => item.ref === ref);
  if (!match) { notes.push(`decision ${index}: matter ${ref} not in context; dropped`); return planned; }
  return { ...planned, matter_id: match.matter_id };
}

/** 只接受本次上下文里给出过的 o / m 编号；同一件事不重复。 */
function withWithdraw(planned: PlannedDecision, source: TriageOutputDecision, context: PlanContext, index: number, notes: string[]): PlannedDecision {
  const targets: WithdrawTarget[] = [];
  for (const item of source.withdraw ?? []) {
    const ref = item.ref.trim();
    const open = context.open_items?.find((entry) => entry.ref === ref);
    const matter = context.matters?.find((entry) => entry.ref === ref);
    if (!open && !matter) { notes.push(`decision ${index}: withdraw ${ref} not in context; dropped`); continue; }
    const reason = clean(item.reason).slice(0, 200);
    if (!targets.some((entry) => entry.ref === ref)) {
      targets.push(open ? { ref, reason, decision_id: open.decision_id } : { ref, reason, matter_id: matter!.matter_id });
    }
  }
  return targets.length ? { ...planned, withdraw: targets } : planned;
}

/** TD-1 第 9 节 skip 模式：整段一个 ignore 结论，reason=prefilter_chitchat。 */
export function planPrefilterSkip(
  context: PlanContext, options: { chitchat: number; reason: string; truncatedCount?: number }
): TriagePlan {
  const messages = new Map(context.segment.map((item) => [item.ref, item]));
  const refs = [...context.triage_refs];
  const decisions: PlannedDecision[] = refs.length ? [{
    conclusion: "ignore", refs, event_ids: refs.map((ref) => messages.get(ref)?.event_id ?? Number(ref.slice(1))),
    reason: options.reason, purpose: "", risk: "low", confidence: clamp01(options.chitchat), memories: []
  }] : [];
  return finish({ decisions, notes: [`prefilter: chitchat=${options.chitchat}; triage model skipped`], status: "skipped" },
    messages, options.truncatedCount ?? 0);
}

export type TriageApplyInput = {
  job: Pick<InboxTriageJob, "chat" | "pendingEventIds" | "truncatedEventIds">;
  context: Pick<TriageContext, "triage_refs" | "segment" | "project"> & Partial<Pick<TriageContext, "precedents">>;
  runId: number;
  bundleId: number;
  plan: TriagePlan;
  /** 与结论同一事务写进 inbox_triage_runs 的字段（模型、token、原始输出） */
  runPatch?: Omit<InboxTriageRunPatch, "status">;
  /** 设置了需确认项目的项目 id（7.4 第 2 条） */
  projectsRequiringConfirmation?: Iterable<string>;
  now?: Date;
};

export type TriageApplyResult = {
  decisions: InboxDecisionRecord[]; memoryIds: string[];
  /** 命中用户强设定、可以直接做的确认卡（ADR-XW-0103 §7.4） */
  standingAskIds: number[];
  resumedIssues: ResumedIssue[];
  /** 模型判断对方不需要了、已撤掉的事，要告诉用户的话（由运行时发出） */
  withdrawNotices: WithdrawNotice[];
};

export class TriageSegmentChangedError extends Error {
  constructor(message: string) { super(message); this.name = "TriageSegmentChangedError"; }
}

/** 7.2 第 7–8 条与 7.3：单事务写入全部结论。 */
export function applyTriageDecisions(db: RunnerDatabase, input: TriageApplyInput): TriageApplyResult {
  const now = input.now ?? new Date();
  // 记忆、标题、草稿里的编号先按聊天原文改回来，后面都用改好的。
  input = { ...input, plan: restoreExactRefsDeep(db, input.plan) };
  const chat = input.job.chat;
  const requiring = new Set(input.projectsRequiringConfirmation ?? []);
  const segmentSenders = [...new Set(input.context.segment.filter((item) => item.to_triage).map((item) => item.sender_key).filter(Boolean))];
  return db.transaction((): TriageApplyResult => {
    assertSegmentPending(db, chat.id, input.job.pendingEventIds);
    const decisions = groupAwaitedReplies(db, input.plan.decisions);
    let intakeRunId = 0;
    const attentionIntakeRun = () => intakeRunId ||= createIntakeRun(db, {
      bundle_id: input.bundleId, skill_id: TRIAGE_SCHEMA_ID, status: "succeeded", model: input.runPatch?.model ?? "",
      input_summary: { inbox_triage_run_id: input.runId, inbox_chat_id: chat.id }
    }, now).id;
    const records: InboxDecisionRecord[] = [];
    const memoryIds: string[] = [];
    // ADR-XW-0103 §7.3：和用户以往的做法对不上的那个结论，不照办，先问用户。
    const conflict = findPrecedentConflict(decisions, input.context.precedents ?? [], input.context.segment);
    // §7.3：对方交付了东西、没说要做什么、又没有先例：模型只能猜，先问用户。
    const unclear = conflict ? null : findUnclearDelivery(decisions, input.context.precedents ?? [], input.context.segment, chat.chat_type !== "group");
    // §7.4：用户说过「以后直接做 / 先问我 / 不用管」的，比先例优先。
    const standing = findStandingMatches(db, {
      source: chat.source, chatId: chat.id, chatProjectId: chat.project_id, segment: input.context.segment, decisions, now
    });
    const standingAskIds: number[] = [];
    const resumedIssues: ResumedIssue[] = [];
    const withdrawNotices: WithdrawNotice[] = [];
    decisions.forEach((original, index) => {
      // 分拣模型运行期间主人也可能叫停。事务内重读，在建卡、写记忆、发起审批之前截断。
      const related = original.matter_id ?? quotedMatterFor(db, chat.id, original.event_ids)
        ?? (original.conclusion === "direct_task" ? matchStoppedQuery(db, chat.id, original.event_ids, now) : null);
      if (related && ownerStopped(db, related)) {
        attachTriageMessages(db, { matterId: related, conclusion: "ignore", eventIds: original.event_ids, segment: input.context.segment, now });
        const record = createInboxDecision(db, {
          triage_run_id: input.runId, inbox_chat_id: chat.id, conclusion: "ignore", reason: "self_handled", event_ids: original.event_ids
        }, now);
        markCovered(db, chat.id, record.id, original.event_ids);
        records.push(record);
        return;
      }
      const match = standing.find((item) => item.index === index || item.merged.includes(index));
      const dropped = match && (match.index !== index || match.instruction.mode === "ignore");
      const planned: PlannedDecision = dropped ? { ...original, conclusion: "ignore", reason: "standing_instruction" } : original;
      const evidence = evidenceRefs(planned);
      // ADR-XW-0101：run_skill 由宿主重新核对授权、触发范围与参数；不过关的退回普通任务，不丢（ADR-XW-0103 §7.6）。
      const skillPlan = planned.conclusion === "run_skill" ? planSkillRun(db, {
        skill_id: planned.skill?.id ?? "", params: planned.skill?.params ?? {}, chat, sender_keys: segmentSenders,
        triage_run_id: input.runId, evidence_refs: evidence, external_event_id: Math.max(0, ...planned.event_ids)
      }) : null;
      let decision: PlannedDecision = skillPlan && !skillPlan.ok ? skillFallback(db, planned) : { ...planned };
      if (decision.conclusion === "direct_task") {
        const raw = input.context.segment.filter((item) => decision.refs.includes(item.ref)).map((item) => item.text).join("\n");
        if (decision.risk === "high" || !decision.purpose) {
          decision = { ...decision, conclusion: "triage_issue", risk: "high",
            issue: { title: (decision.purpose || decision.reason || raw).slice(0, 120), body: raw, project_id: chat.project_id, project_confidence: 0 } };
        }
      }
      const family = decisionFamily(decision);
      decision.self_start_precedents = family === "none" || family === "other" ? 0 : Math.max(0, ...(input.context.precedents ?? [])
        .filter((group) => group.refs.some((ref) => decision.refs.includes(ref)))
        .flatMap((group) => group.precedents.actions.filter((action) => actionFamily(action.label) === family).map((action) => action.count)));
      const waitedFor = new Set(input.context.segment.filter((message) => decision.refs.includes(message.ref))
        .map((message) => matchWaitingMatter(db, chat.source, message.sender_key, message.text)).filter((id) => id !== null));
      // 模型指认的优先，其次是引用，最后才按字面猜是不是在答我们等的那件事。
      const waitedMatter = waitedFor.size === 1 ? [...waitedFor][0]! : null;
      let matterId = decision.matter_id ?? (decision.conclusion === "ignore" ? null : related ?? waitedMatter);
      // 挂上消息会结束等待，先锁定原单。补充材料未重述项目时沿用原项目，仍走项目确认检查。
      const awaited = matterId && !dropped && (match || decision.conclusion === "triage_issue")
        ? awaitedIssue(db, matterId, decision.event_ids) : null;
      if (awaited && decision.issue && !decision.issue.project_id && (!chat.project_id || chat.project_id === awaited.issue.project_id)) {
        decision = { ...decision, issue: { ...decision.issue, project_id: awaited.issue.project_id, project_confidence: 1 } };
      }
      const projectId = decision.conclusion === "triage_issue" ? resolveProject(decision, input.context.project, requiring) : null;
      const resumed = awaited && projectId && !projectId.confirmation_required
        ? resumeAwaitedIssue(db, { ...awaited, decision, segment: input.context.segment, chat, now, standing: match })
        : null;
      const withdraw = withdrawalsOf(db, decision, matterId, resumed?.issueId);
      let proposalId = "";
      let attentionId = 0;
      const writtenMemories = writeMemories(db, chat, decision, segmentSenders, projectId?.project_id ?? "", now);
      memoryIds.push(...writtenMemories);
      const base = basePayload(chat, input.runId, evidence);
      if (resumed) {
        resumedIssues.push(resumed);
      } else if (match && !dropped && (!awaited || match.hold)) {
        const refs = new Set(match.refs);
        attentionId = createPrecedentAskItem(db, {
          runId: input.runId, index, chat, decision, now, project: projectId, standing: match,
          evidence: input.context.segment.filter((message) => refs.has(message.ref)).map((message) => `external_event:${message.event_id}`),
          skill: skillPlan?.ok ? { payload: skillPlan.payload, summary: skillPlan.summary } : null,
          eventIds: input.context.segment.filter((message) => refs.has(message.ref)).map((message) => message.event_id),
          bundleId: input.bundleId, intakeRunId: attentionIntakeRun()
        });
        standingAskIds.push(attentionId);
      } else if (!dropped && (conflict ?? unclear)?.index === index && decision.conclusion !== "needs_review") {
        const refs = new Set(conflict?.group.refs ?? unclear!.refs);
        attentionId = createPrecedentAskItem(db, {
          runId: input.runId, index, chat, decision, evidence, now, project: projectId, conflict: conflict ?? undefined, unclear: unclear ?? undefined,
          skill: skillPlan?.ok ? { payload: skillPlan.payload, summary: skillPlan.summary } : null,
          eventIds: input.context.segment.filter((message) => refs.has(message.ref)).map((message) => message.event_id),
          bundleId: input.bundleId, intakeRunId: attentionIntakeRun()
        });
      } else switch (decision.conclusion) {
        case "direct_task":
          if (matterId) {
            attachTriageMessages(db, { matterId, conclusion: decision.conclusion, eventIds: decision.event_ids, segment: input.context.segment, now });
          } else {
            matterId = entrustMatter(db, { title: decision.purpose.slice(0, 120), source: chat.source,
              chatId: chat.id, projectId: chat.project_id, eventIds: decision.event_ids, now });
          }
          break;
        case "reply_draft":
        case "run_skill":
        case "triage_issue": {
          const goal = decision.issue ? precedentGoal(decision, input.context.precedents ?? [], input.context.segment) : undefined;
          const deferred = {
            runId: input.runId, index, chat, evidence, decision: goal ? { ...decision, issue: { ...decision.issue!, goal } } : decision, now, project: projectId,
            skill: skillPlan?.ok ? { payload: skillPlan.payload, summary: skillPlan.summary } : null
          };
          // ADR-XW-0102：和你自己在做的某个会话有关时先问你，不直接出提案。
          if (decision.related_session) attentionId = createOwnSessionLinkItem(db, { ...deferred, bundleId: input.bundleId, intakeRunId: attentionIntakeRun() });
          else {
            if (!matterId && decision.conclusion === "triage_issue") {
              matterId = findChatActiveIssueMatter(db, {
                chatId: chat.id,
                projectId: projectId?.project_id ?? "",
                title: decision.issue?.title || decision.reason,
                now
              });
            }
            const addedTo = matterId && decision.conclusion === "triage_issue"
              ? appendInboxIssueFollowup(db, matterId, projectId?.project_id ?? "", decision.event_ids, input.context.segment,
                undefined, decision.risk === "low" && !projectId?.confirmation_required)
              : null;
            if (!addedTo) proposalId = createDecisionProposal(db, deferred);
          }
          break;
        }
        case "reminder":
          proposalId = proposal(db, input.runId, index, chat, decision, evidence, "reminder.create", {
            ...base,
            title: redactSensitiveText(decision.reminder!.text),
            summary: redactSensitiveText(decision.reminder!.text),
            due_at: decision.reminder!.due_at,
            // 只使用这件事解析出的项目；没有项目时提醒归属本机控制面。
            ...(projectId?.project_id ? { project_id: projectId.project_id } : {})
          }, redactSensitiveText(decision.reminder!.text), now);
          break;
        case "todo":
          attentionId = createAttentionInboxItem(db, {
            kind: "todo", source: chat.source, bundle_id: input.bundleId, intake_run_id: attentionIntakeRun(),
            title: redactSensitiveText(decision.todo!.title), summary: redactSensitiveText(decision.reason || decision.todo!.title),
            primary_intent: "todo", suggested_actions: ["todo"], confidence: decision.confidence,
            urgency: decision.risk === "high" ? "high" : "", evidence_refs: evidence,
            schema_item: {
              inbox_chat_id: chat.id, inbox_triage_run_id: input.runId, due_at: decision.todo!.due_at, risk: decision.risk
            }
          }, now).id;
          break;
        case "needs_review":
          attentionId = createAttentionInboxItem(db, {
            source: chat.source, bundle_id: input.bundleId, intake_run_id: attentionIntakeRun(),
            title: bt("b.pi.inbox.triageApply.1", { value: chat.label || chat.chat_key }), summary: decision.reason || "needs_review",
            primary_intent: "inbox_needs_review", suggested_actions: ["ask_user"], confidence: decision.confidence,
            urgency: decision.risk === "high" ? "high" : "", evidence_refs: evidence,
            schema_item: { inbox_chat_id: chat.id, inbox_triage_run_id: input.runId, reason: decision.reason }
          }, now).id;
          break;
        default:
          break;
      }
      const record = createInboxDecision(db, {
        triage_run_id: input.runId, inbox_chat_id: chat.id, conclusion: decision.conclusion,
        reason: redactSensitiveText(decision.reason), purpose: redactSensitiveText(decision.purpose), event_ids: decision.event_ids,
        project_id: projectId?.project_id ?? "", proposal_id: proposalId, attention_item_id: attentionId, memory_ids: writtenMemories
      }, now);
      markCovered(db, chat.id, record.id, decision.event_ids);
      // 先挂消息再撤：撤掉时连刚挂上的一起了结，不会结掉之后又被同一条消息叫醒。
      if (resumed) {
        // 续办时材料、挂靠、原单入队是同一笔写入，不能只成功其中一部分。
        attachTriageMessages(db, { matterId: resumed.matterId, conclusion: decision.conclusion,
          eventIds: decision.event_ids, segment: input.context.segment, now });
        // 没填 waiting_person_key 时，按最初委托人认出的答复也要结束等待。
        if (getMatter(db, resumed.matterId)?.status === "waiting_others") {
          const text = input.context.segment.find(item => item.event_id === resumed.eventId)?.text ?? "";
          recordWaitedReply(db, resumed.matterId, resumed.eventId, text, now, { needsDecision: false });
        }
      } else if (matterId && decision.conclusion !== "direct_task") attachToMatter(db, { ...decision, matter_id: matterId }, input.context.segment, now);
      if (withdraw.length) {
        const who = input.context.segment.find((message) => decision.refs.includes(message.ref) && !message.is_self)?.sender_name ?? "";
        withdrawNotices.push(...applyWithdrawals(db, { chatId: chat.id, targets: withdraw, who, eventIds: decision.event_ids, triageRunId: input.runId, now }));
      }
      if (decision.conclusion === "triage_issue" || decision.conclusion === "run_skill" || decision.conclusion === "reminder") {
        if (decision.conclusion !== "reminder") {
          supersedeTodosOnTriageUpgrade(db, {
            chatId: chat.id,
            eventIds: decision.event_ids,
            matterId,
            newConclusion: decision.conclusion,
            proposalId,
            now
          });
        }
        if (proposalId) {
          deduplicateInboxProposals(db, {
            chatId: chat.id,
            eventIds: decision.event_ids,
            matterId,
            newConclusion: decision.conclusion,
            newProposalId: proposalId,
            projectId: projectId?.project_id ?? "",
            title: decision.issue?.title || decision.reminder?.text || decision.reason,
            now
          });
        }
      }
      if (attentionId > 0) {
        deduplicateSameChatAttentionItems(db, {
          chatId: chat.id,
          newAttentionId: attentionId,
          title: decision.todo?.title || decision.issue?.title || decision.reason || "",
          now
        });
      }
      records.push(record);
    });
    markContext(db, chat.id, input.job.truncatedEventIds);
    const cursor = Math.max(0, ...input.job.pendingEventIds, ...input.job.truncatedEventIds);
    db.sqlite.run("update inbox_chats set cursor_event_id=max(cursor_event_id, ?), updated_at=? where id=?", [cursor, now.toISOString(), chat.id]);
    updateInboxTriageRun(db, input.runId, { ...input.runPatch, status: input.plan.status, bundle_id: input.bundleId }, now);
    return { decisions: records, memoryIds, standingAskIds, resumedIssues, withdrawNotices };
  }).immediate();
}

/**
 * 我们在等这个人的东西，他的消息又挂到了这件事上：那是等的东西到了（或者他有了答复），不是不需要了。
 * 模型常把「他答应的事办完了」写成撤掉这件事（2026-12-23 #396），照办的话东西到了也没人看。交给这件事的会话看过再结。
 */
function withdrawalsOf(db: RunnerDatabase, decision: PlannedDecision, matterId: number | null, resumedId?: number): WithdrawTarget[] {
  return (decision.withdraw ?? []).filter(target => {
    // 新版替换旧材料时，模型可能同时要求撤回原任务的 o 编号。其他任务仍可正常撤回。
    if (resumedId && target.decision_id) {
      const proposal = getInboxDecision(db, target.decision_id)?.proposal_id;
      if (proposal && proposalIssue(db, proposal)?.id === resumedId) return false;
    }
    return !(matterId && target.matter_id && resolveMatterId(db, target.matter_id) === resolveMatterId(db, matterId)
      && decision.event_ids.some(id => isAwaitedArrival(db, matterId, id)));
  });
}

/** 模型没指认事项时，按引用找：回复引用了某件还没办完的事的消息，就是那件事的后续。 */
function quotedMatterFor(db: RunnerDatabase, chatId: number, eventIds: number[]): number | null {
  for (const id of eventIds) {
    const row = db.sqlite.query<{ content: string; is_self: number }, [number]>("select content, is_self from external_events where id = ?").get(id);
    if (!row || row.is_self === 1) continue;
    // 渠道给了被引用消息的编号就认编号；没给（或那条没收到）才按引用的文字对。
    const original = quotedOriginal(db, id);
    const matterId = original ? openMatterOf(db, original.id) : quotedOpenMatter(db, chatId, row.content);
    if (matterId !== null) return matterId;
  }
  return null;
}

function openMatterOf(db: RunnerDatabase, eventId: number): number | null {
  const matterId = matterForEntity(db, "external_event", eventId);
  return matterId !== null && (ownerStopped(db, matterId) || !isClosedStatus(getMatter(db, matterId)!.status)) ? matterId : null;
}

/** 挂事项失败不能挡住分拣：结论照常落库，这条消息之后由 T2 的派生关系挂靠。 */
function attachToMatter(db: RunnerDatabase, decision: PlannedDecision, segment: TriageContext["segment"], now: Date): void {
  try { attachTriageMessages(db, { matterId: decision.matter_id!, conclusion: decision.conclusion, eventIds: decision.event_ids, segment, now }); }
  catch (error) { console.error(JSON.stringify({ event: "triage_matter_attach_failed", matter_id: decision.matter_id, error: error instanceof Error ? error.message : String(error) })); }
}
