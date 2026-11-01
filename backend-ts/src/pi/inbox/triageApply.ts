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
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { createInboxDecision, type InboxConclusion, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { updateInboxTriageRun, type InboxTriageRunPatch } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { rememberInferredMemory, INFERRED_MEMORY_SEGMENT_LIMIT, type InferredMemoryCandidate } from "../memory/inferredMemory.ts";
import type { InboxTriageJob } from "./inboxScheduler.ts";
import type { TriageContext, TriageContextMessage } from "./triageContext.ts";
import { TRIAGE_SCHEMA_ID, type TriageOutput, type TriageOutputDecision, type TriageOutputMemory } from "./triageSchema.ts";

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

const ACTIONABLE = new Set<InboxConclusion>(["reply_draft", "todo", "reminder", "triage_issue"]);

export type PlannedDecision = {
  conclusion: InboxConclusion;
  refs: string[];
  event_ids: number[];
  reason: string;
  purpose: string;
  risk: "low" | "high";
  confidence: number;
  draft?: string;
  todo?: { title: string; due_at: string };
  reminder?: { text: string; due_at: string };
  issue?: { title: string; body: string; project_id: string; project_confidence: number };
  memories: TriageOutputMemory[];
};

export type TriagePlan = {
  decisions: PlannedDecision[];
  /** 校验中发生的修正，写进 run.output_json 便于审计与评测 */
  notes: string[];
  /** skipped：Jev 预分类判为闲聊，整段 ignore，未调用分拣模型（TD-1 第 9 节） */
  status: "applied" | "invalid" | "skipped";
};

type PlanContext = Pick<TriageContext, "triage_refs" | "segment">;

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
    if (fresh.length === 0) { notes.push(`decision ${index}: no uncovered refs; dropped`); return; }
    fresh.forEach((ref) => covered.add(ref));
    planned.push(normalizeDecision(make(decision.conclusion as InboxConclusion, fresh, clean(decision.reason), decision), decision, index, notes));
  });

  const missing = triageRefs.filter((ref) => !covered.has(ref));
  if (missing.length) {
    notes.push(`not covered: ${missing.join(",")}`);
    planned.push(make("needs_review", missing, "not_covered"));
  }

  let decisions = mergeOverflow(planned, (decision) => decision.conclusion === "reply_draft", 1, "multiple_reply_drafts", notes, make);
  decisions = mergeOverflow(decisions, (decision) => ACTIONABLE.has(decision.conclusion), TRIAGE_PROPOSAL_LIMIT, "proposal_limit", notes, make);
  capMemories(decisions, notes);
  return finish({ decisions, notes, status: "applied" }, messages, options.truncatedCount ?? 0);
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

function normalizeDecision(planned: PlannedDecision, source: TriageOutputDecision, index: number, notes: string[]): PlannedDecision {
  planned.memories = [...(source.memories ?? [])];
  switch (planned.conclusion) {
    case "reply_draft": {
      const purpose = clean(source.purpose);
      const draft = clean(source.draft);
      if (!purpose || !draft) {
        notes.push(`decision ${index}: reply_draft without ${purpose ? "draft" : "purpose"}; downgraded to ignore`);
        return { ...planned, conclusion: "ignore", reason: "no_concrete_ask" };
      }
      if (draft.length > TRIAGE_DRAFT_MAX_CHARS) notes.push(`decision ${index}: draft truncated to ${TRIAGE_DRAFT_MAX_CHARS} chars`);
      return { ...planned, purpose, draft: draft.slice(0, TRIAGE_DRAFT_MAX_CHARS) };
    }
    case "todo": {
      const title = clean(source.todo?.title);
      if (!title) return downgrade(planned, "missing_todo", index, notes);
      return { ...planned, todo: { title, due_at: isoOrEmpty(source.todo?.due_at) } };
    }
    case "reminder": {
      const text = clean(source.reminder?.text);
      const due = isoOrEmpty(source.reminder?.due_at);
      if (!text || !due) return downgrade(planned, "missing_reminder", index, notes);
      return { ...planned, reminder: { text, due_at: due } };
    }
    case "triage_issue": {
      const title = clean(source.issue?.title);
      if (!title) return downgrade(planned, "missing_issue", index, notes);
      return {
        ...planned,
        issue: {
          title, body: clean(source.issue?.body), project_id: clean(source.issue?.project_id),
          project_confidence: clamp01(source.issue?.project_confidence ?? 0)
        }
      };
    }
    case "remember":
      if (planned.memories.length === 0) notes.push(`decision ${index}: remember without memories`);
      return planned;
    default:
      return planned;
  }
}

function downgrade(planned: PlannedDecision, reason: string, index: number, notes: string[]): PlannedDecision {
  notes.push(`decision ${index}: ${planned.conclusion} ${reason}; changed to needs_review`);
  return { ...planned, conclusion: "needs_review", reason, memories: [] };
}

/** 超出上限的结论合并成一个 needs_review，放在第一个溢出的位置。 */
function mergeOverflow(
  decisions: PlannedDecision[], matches: (decision: PlannedDecision) => boolean, limit: number, reason: string, notes: string[],
  make: (conclusion: InboxConclusion, refs: string[], reason: string) => PlannedDecision
): PlannedDecision[] {
  let seen = 0;
  let merged: PlannedDecision | null = null;
  const result: PlannedDecision[] = [];
  for (const decision of decisions) {
    if (!matches(decision)) { result.push(decision); continue; }
    seen++;
    if (seen <= limit) { result.push(decision); continue; }
    if (!merged) { merged = make("needs_review", [], reason); result.push(merged); }
    merged.refs.push(...decision.refs);
    merged.event_ids.push(...decision.event_ids);
    if (decision.risk === "high") merged.risk = "high";
  }
  if (merged) notes.push(`${reason}: ${seen - limit} decision(s) merged into needs_review`);
  return result;
}

function capMemories(decisions: PlannedDecision[], notes: string[]): void {
  let budget = TRIAGE_MEMORY_LIMIT;
  let dropped = 0;
  for (const decision of decisions) {
    if (decision.conclusion === "needs_review") {
      dropped += decision.memories.length;
      decision.memories = [];
      continue;
    }
    const kept = decision.memories.slice(0, budget);
    dropped += decision.memories.length - kept.length;
    budget -= kept.length;
    decision.memories = kept;
  }
  if (dropped > 0) notes.push(`memory limit: ${dropped} memory candidate(s) dropped`);
}

/** 第 6 条敏感词兜底与 5.4 截断说明。 */
function finish(plan: TriagePlan, messages: Map<string, TriageContextMessage>, truncatedCount: number): TriagePlan {
  for (const decision of plan.decisions) {
    const texts = decision.refs.map((ref) => messages.get(ref)?.text ?? "");
    if (isSensitiveText(...texts, decision.purpose, decision.draft, decision.todo?.title, decision.reminder?.text,
      decision.issue?.title, decision.issue?.body, ...decision.memories.map((memory) => memory.text))) {
      decision.risk = "high";
    }
  }
  if (truncatedCount > 0 && plan.decisions[0]) {
    const note = `另有 ${truncatedCount} 条更早的消息超过单段上限，只作上下文`;
    plan.decisions[0].reason = plan.decisions[0].reason ? `${plan.decisions[0].reason}；${note}` : note;
    plan.notes.push(`segment truncated: ${truncatedCount} earlier message(s) marked context`);
  }
  return plan;
}

export type TriageApplyInput = {
  job: Pick<InboxTriageJob, "chat" | "pendingEventIds" | "truncatedEventIds">;
  context: Pick<TriageContext, "triage_refs" | "segment" | "project">;
  runId: number;
  bundleId: number;
  plan: TriagePlan;
  /** 与结论同一事务写进 inbox_triage_runs 的字段（模型、token、原始输出） */
  runPatch?: Omit<InboxTriageRunPatch, "status">;
  /** 设置了需确认项目的项目 id（7.4 第 2 条） */
  projectsRequiringConfirmation?: Iterable<string>;
  now?: Date;
};

export type TriageApplyResult = { decisions: InboxDecisionRecord[]; memoryIds: string[] };

export class TriageSegmentChangedError extends Error {
  constructor(message: string) { super(message); this.name = "TriageSegmentChangedError"; }
}

/** 7.2 第 7–8 条与 7.3：单事务写入全部结论。 */
export function applyTriageDecisions(db: RunnerDatabase, input: TriageApplyInput): TriageApplyResult {
  const now = input.now ?? new Date();
  const chat = input.job.chat;
  const requiring = new Set(input.projectsRequiringConfirmation ?? []);
  const segmentSenders = [...new Set(input.context.segment.filter((item) => item.to_triage).map((item) => item.sender_key).filter(Boolean))];
  return db.transaction((): TriageApplyResult => {
    assertSegmentPending(db, chat.id, input.job.pendingEventIds);
    let intakeRunId = 0;
    const attentionIntakeRun = () => intakeRunId ||= createIntakeRun(db, {
      bundle_id: input.bundleId, skill_id: TRIAGE_SCHEMA_ID, status: "succeeded", model: input.runPatch?.model ?? "",
      input_summary: { inbox_triage_run_id: input.runId, inbox_chat_id: chat.id }
    }, now).id;
    const records: InboxDecisionRecord[] = [];
    const memoryIds: string[] = [];
    input.plan.decisions.forEach((decision, index) => {
      const evidence = evidenceRefs(decision);
      const projectId = decision.conclusion === "triage_issue" ? resolveProject(decision, input.context.project, requiring) : null;
      let proposalId = "";
      let attentionId = 0;
      const writtenMemories = writeMemories(db, chat, decision, segmentSenders, projectId?.project_id ?? boundProject(input.context.project), now);
      memoryIds.push(...writtenMemories);
      const base = basePayload(chat, input.runId, evidence);
      switch (decision.conclusion) {
        case "reply_draft":
          proposalId = proposal(db, input.runId, index, chat, decision, evidence, "message.reply_draft", {
            ...base,
            draft: redactSensitiveText(decision.draft ?? ""),
            purpose: redactSensitiveText(decision.purpose),
            reply_target: replyTarget(chat),
            external_event_id: Math.max(...decision.event_ids),
            target_chat_key: chat.chat_key,
            target_thread_key: chat.thread_key
          }, redactSensitiveText(decision.purpose), now);
          break;
        case "reminder":
          proposalId = proposal(db, input.runId, index, chat, decision, evidence, "reminder.create", {
            ...base,
            title: redactSensitiveText(decision.reminder!.text),
            summary: redactSensitiveText(decision.reminder!.text),
            due_at: decision.reminder!.due_at,
            // 会话绑定了项目时归入该项目；未绑定时提醒归属本机控制面（ADR 2.6：提醒只触达用户，不需要项目）。
            ...(boundProject(input.context.project) ? { project_id: boundProject(input.context.project) } : {})
          }, redactSensitiveText(decision.reminder!.text), now);
          break;
        case "triage_issue":
          proposalId = proposal(db, input.runId, index, chat, decision, evidence, "issue.create",
            issuePayload(db, base, chat, decision, projectId!), redactSensitiveText(decision.issue!.title), now,
            projectId!.project_id ? [{ kind: "project", id: projectId!.project_id, confidence: projectId!.confidence }] : []);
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
            title: `分拣需人工查看：${chat.label || chat.chat_key}`, summary: decision.reason || "needs_review",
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
      records.push(record);
    });
    markContext(db, chat.id, input.job.truncatedEventIds);
    const cursor = Math.max(0, ...input.job.pendingEventIds, ...input.job.truncatedEventIds);
    db.sqlite.run("update inbox_chats set cursor_event_id=max(cursor_event_id, ?), updated_at=? where id=?", [cursor, now.toISOString(), chat.id]);
    updateInboxTriageRun(db, input.runId, { ...input.runPatch, status: input.plan.status, bundle_id: input.bundleId }, now);
    return { decisions: records, memoryIds };
  }).immediate();
}

function assertSegmentPending(db: RunnerDatabase, chatId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  const count = db.sqlite.query<{ n: number }, number[]>(
    `select count(*) as n from external_events where inbox_chat_id=? and inbox_status='pending' and id in (${eventIds.map(() => "?").join(",")})`
  ).get(chatId, ...eventIds)?.n ?? 0;
  if (count !== eventIds.length) throw new TriageSegmentChangedError(`segment changed during triage: ${count}/${eventIds.length} still pending`);
}

function markCovered(db: RunnerDatabase, chatId: number, decisionId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  db.sqlite.run(
    `update external_events set inbox_status='covered', inbox_decision_id=? where inbox_chat_id=? and inbox_status='pending'
       and id in (${eventIds.map(() => "?").join(",")})`,
    [decisionId, chatId, ...eventIds]
  );
}

function markContext(db: RunnerDatabase, chatId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  db.sqlite.run(
    `update external_events set inbox_status='context' where inbox_chat_id=? and inbox_status='pending'
       and id in (${eventIds.map(() => "?").join(",")})`,
    [chatId, ...eventIds]
  );
}

function writeMemories(
  db: RunnerDatabase, chat: InboxChatRecord, decision: PlannedDecision, senders: string[], projectId: string, now: Date
): string[] {
  if (decision.memories.length === 0) return [];
  const candidates: InferredMemoryCandidate[] = decision.memories.map((memory) => ({
    text: redactSensitiveText(memory.text), kind: memory.kind, about: memory.about, valid_until: memory.valid_until,
    confidence: decision.confidence
  }));
  const result = rememberInferredMemory(db, {
    source: chat.source, inboxChatID: chat.id, senders, projectID: projectId || undefined,
    sourceLabel: `${chat.source} · ${chat.label || chat.chat_key}`, eventRefs: decision.refs, now
  }, candidates);
  return result.written.map((item) => item.id);
}

function basePayload(chat: InboxChatRecord, runId: number, evidence: string[]) {
  return {
    source: chat.source,
    source_kind: "inbox",
    origin: "external",
    inbox_chat_id: chat.id,
    inbox_triage_run_id: runId,
    evidence_refs: evidence,
    action_mode: INBOX_SOURCE_POLICY.action_mode,
    source_policy: structuredClone(INBOX_SOURCE_POLICY) as Record<string, unknown>
  };
}

function issuePayload(
  db: RunnerDatabase, base: ReturnType<typeof basePayload>, chat: InboxChatRecord, decision: PlannedDecision,
  project: { project_id: string; confidence: number; confirmation_required: boolean }
) {
  const links = sourceLinks(db, decision.event_ids);
  const sourceLines = links.map((link) => `- external_event:${link.external_event_id}${link.url ? ` ${link.url}` : ""}`);
  const body = [
    redactSensitiveText(decision.issue!.body || decision.reason),
    "",
    "## 来源",
    `- ${chat.source} · ${chat.label || chat.chat_key}（inbox_chat:${chat.id}）`,
    ...sourceLines
  ].join("\n").trim();
  return {
    ...base,
    title: redactSensitiveText(decision.issue!.title),
    body,
    status: "triage",
    project_id: project.project_id,
    project_confidence: project.confidence,
    project_confirmation_required: project.confirmation_required,
    project_confirmed: false,
    source_links: links,
    issue_policy: { ...INBOX_SOURCE_POLICY.issue_policy, require_project_confirmation: project.confirmation_required }
  };
}

function proposal(
  db: RunnerDatabase, runId: number, index: number, chat: InboxChatRecord, decision: PlannedDecision, evidence: string[],
  type: string, payload: Record<string, unknown>, summary: string, now: Date, targetHints: Record<string, unknown>[] = []
): string {
  const record = createActionProposal(db, {
    id: `inbox-triage-${runId}-${index + 1}`,
    origin: "inbox",
    skill_run_id: `inbox_triage_run:${runId}`,
    source_item_ids: [`inbox_chat:${chat.id}`],
    summary: summary || decision.reason || type,
    evidence_refs: evidence,
    target_hints: targetHints,
    confidence: decision.confidence,
    status: "proposed",
    actions: [{
      id: `action-1-${type.replace(/[^a-z0-9]+/gi, "-")}`,
      type, payload, risk: decision.risk, requires_approval: true, confidence: decision.confidence,
      rationale: redactSensitiveText(decision.reason), summary: summary || decision.reason, evidence_refs: evidence, target_hints: targetHints
    }]
  }, now);
  return record.id;
}

/** 7.4：绑定的会话直接用绑定项目；未绑定时只接受项目列表里的项目，低置信或项目要求确认时标记需确认。 */
function resolveProject(
  decision: PlannedDecision, project: TriageContext["project"], requiring: Set<string>
): { project_id: string; confidence: number; confirmation_required: boolean } {
  if (project.mode === "bound") return { project_id: project.project_id, confidence: 1, confirmation_required: false };
  const candidate = decision.issue?.project_id ?? "";
  const projectId = project.project_ids.includes(candidate) ? candidate : "";
  const confidence = projectId ? decision.issue?.project_confidence ?? 0 : 0;
  return {
    project_id: projectId,
    confidence,
    confirmation_required: projectId === "" || confidence < PROJECT_CONFIDENCE_THRESHOLD || requiring.has(projectId)
  };
}

function boundProject(project: TriageContext["project"]): string {
  return project.mode === "bound" ? project.project_id : "";
}

/** 回复草稿把最后一条被覆盖的消息放在最前，执行侧据此定位回复的消息。 */
function evidenceRefs(decision: PlannedDecision): string[] {
  const ids = [...decision.event_ids].sort((a, b) => b - a);
  return ids.map((id) => `external_event:${id}`);
}

function replyTarget(chat: InboxChatRecord): Record<string, unknown> {
  return structuredClone(chat.reply_target ?? {});
}

function sourceLinks(db: RunnerDatabase, eventIds: number[]): { external_event_id: number; url: string }[] {
  return [...eventIds].sort((a, b) => a - b).map((id) => {
    const row = db.sqlite.query<{ json: string | null }, [number]>("select normalized_message_json as json from external_events where id=?").get(id);
    let url = "";
    try { url = String(JSON.parse(row?.json ?? "{}")?.url ?? ""); } catch { url = ""; }
    return { external_event_id: id, url: /^https?:\/\//i.test(url) ? url : "" };
  });
}

function clean(value: string | undefined): string {
  return (value ?? "").trim();
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function isoOrEmpty(value: string | undefined): string {
  const text = clean(value);
  if (!text) return "";
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}
