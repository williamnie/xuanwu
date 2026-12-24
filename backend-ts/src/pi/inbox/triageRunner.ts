import type { ResumedIssue } from "./awaitedIssue.ts";
/**
 * TD-1 11.1 `triageRunner`：一段对话一次结构化模型调用。
 *
 * 流程：组装上下文（triageContext）→ 写快照与 run → 调模型 → schema 校验（失败同一输入重试一次）
 * → 确定性校验与单事务落地（triageApply）。模型通过 `TriageModel` 注入：运行时用 PI 模型策略
 * 取分拣模型（triageModel.ts），测试与回放注入假模型。
 *
 * 返回值是调度器（inboxScheduler）的 `InboxTriageOutcome`，可直接作为调度器的 `triage` 处理器。
 */
import { reconcileLatestSelfReply } from "./selfReplySupersede.ts";
import type { WithdrawNotice } from "./inboxWithdraw.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createInboxTriageRun, updateInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { InboxTriageHandler, InboxTriageJob, InboxTriageOutcome } from "./inboxScheduler.ts";
import { recordTriageLedger } from "../brain/brainLedgerHooks.ts";
import { applyTriageDecisions, planPrefilterSkip, planTriageDecisions, type TriagePlan } from "./triageApply.ts";
import { getPiSoul } from "../../db/repositories/pi/soul.ts";
import { soulTriageSummary } from "../soul/soul.ts";
import { buildTriageContext, saveTriageContextSnapshot, type TriageContextOptions, type TriageSelfProfile } from "./triageContext.ts";
import { triagePromptVersion, triageSystemPrompt } from "./triagePrompt.ts";
import { DEFAULT_PREFILTER_THRESHOLD, isTrivialChitchatSegment, PREFILTER_SKIP_REASON, runTriagePrefilter, type InboxPrefilterOptions, type InboxPrefilterResult } from "./triagePrefilter.ts";
import { readTriageRules } from "./triageRules.ts";
import { paceSummary, type PaceDecision } from "./triagePacing.ts";
import { parseTriageOutput, TRIAGE_OUTPUT_SCHEMA, TRIAGE_SCHEMA_ID, type TriageOutput } from "./triageSchema.ts";

export type TriageModelRequest = {
  triageRunId?: number;
  systemPrompt: string;
  userPrompt: string;
  schema: Record<string, unknown>;
  schemaId: string;
  /** 1 为首次调用，2 为 schema 校验失败后的重试 */
  attempt: number;
  signal: AbortSignal;
};

export type TriageModelResponse = {
  /** 模型输出：已解析的对象或原始文本 */
  output: unknown;
  /** 实际使用的模型，例如 `openai/gpt-5-mini` */
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
};

export type TriageModel = (request: TriageModelRequest) => Promise<TriageModelResponse>;

/** 没有可用的分拣模型：调度器据此进 waiting_model，不消耗重试次数。 */
export class TriageModelUnavailableError extends Error {
  constructor(message = "no triage model available") {
    super(message);
    this.name = "TriageModelUnavailableError";
  }
}

export type TriageRunnerOptions = {
  model: TriageModel;
  /** 玄武数据目录；从 `inbox/triage-rules.md` 读规则。与 `rules` 二选一 */
  dataDir?: string;
  /** 直接给定已编译的规则与哈希（测试、回放） */
  rules?: { compiled: string; hash: string };
  self?: TriageSelfProfile | ((job: InboxTriageJob) => TriageSelfProfile | undefined);
  timeZone?: string;
  budgets?: TriageContextOptions["budgets"];
  now?: () => Date;
  projectsRequiringConfirmation?: () => Iterable<string>;
  /** TD-1 第 9 节 Jev 预分类；省略即 off */
  prefilter?: InboxPrefilterOptions;
  /** 分拣节奏（triagePacing）：这段话入库时 Jev 的判断；判为说完了的闲聊时不调大模型 */
  pace?: (chatId: number, lastPendingId: number) => PaceDecision | undefined;
  /** R5：要动手的结论落地前交给玄武审议（受 pi.brain.inbox_review 开关控制）；回放与测试不传 */
  /**
   * TD-3：结论落地（事务提交）之后，把本段新建的提案交给放权判定（`runInboxProposalsAutonomy`）。
   * 失败只影响自动执行，不影响分拣结果；省略时提案全部等用户确认。
   */
  onProposalsCreated?: (proposalIds: string[]) => Promise<unknown> | unknown;
  /** 原单已在分拣事务内入队，提交后再唤醒项目。 */
  onIssueResumed?: (issue: ResumedIssue) => void;
  /** ADR-XW-0103 §7.4：命中用户强设定的确认卡，落地后直接照做；失败时卡片留着。 */
  onStandingAsks?: (askIds: number[]) => Promise<unknown> | unknown;
  /** 模型判断对方已不需要、已撤掉的事：告诉用户撤了什么。分拣代码自己不联系用户。 */
  onWithdrawNotices?: (notices: WithdrawNotice[]) => Promise<unknown> | unknown;
};

export type TriageRunResult = InboxTriageOutcome & { runId?: number; plan?: TriagePlan };

/** 分拣一段：调度器的 `triage` 处理器的实现。 */
export async function runInboxTriage(
  db: RunnerDatabase, job: InboxTriageJob, signal: AbortSignal, options: TriageRunnerOptions
): Promise<TriageRunResult> {
  const clock = options.now ?? (() => new Date());
  const rules = options.rules ?? (options.dataDir ? readTriageRules(options.dataDir) : { compiled: "", hash: "" });
  const promptVersion = triagePromptVersion(rules.hash);
  const self = withSoulSummary(db, typeof options.self === "function" ? options.self(job) : options.self);
  const context = buildTriageContext(db, job, {
    self, rules: rules.compiled, timeZone: options.timeZone, now: clock(), budgets: options.budgets
  });
  const pace = job.pendingEventIds.length ? options.pace?.(job.chat.id, job.pendingEventIds.at(-1)!) : undefined;
  // 静默窗和最长等待都没到、也不是手动请求：是节奏判断把它提前了。
  const trigger = job.trigger === "manual" && !job.chat.manual_queued && pace?.settleSec !== undefined ? "pace" : job.trigger;
  const bundle = saveTriageContextSnapshot(db, context, trigger, clock());
  const run = createInboxTriageRun(db, {
    inbox_chat_id: job.chat.id, bundle_id: bundle.id,
    first_event_id: job.events[0]?.id ?? job.pendingEventIds[0] ?? 0, last_event_id: job.cutoffEventId,
    trigger, prompt_version: promptVersion
  }, clock());

  let prefilter: InboxPrefilterResult;
  try {
    prefilter = await runTriagePrefilter(job.chat, context.segment, options.prefilter, signal);
  } catch (error) {
    // 只有中断会走到这里：预分类本身的错误一律放行。
    const message = error instanceof Error ? error.message : String(error);
    updateInboxTriageRun(db, run.id, { status: "failed", error: redactSensitiveText(`interrupted: ${message}`) }, clock());
    throw error;
  }
  if (!prefilter.skip && pace?.skip && job.truncatedEventIds.length === 0) {
    prefilter = { mode: "skip", status: "observed", skip: true, threshold: DEFAULT_PREFILTER_THRESHOLD, model: pace.model,
      kind: "chitchat", chitchat: pace.chitchat, message_count: job.pendingEventIds.length, reason: "pace_chitchat" };
  }
  if (prefilter.mode !== "off" || pace) {
    updateInboxTriageRun(db, run.id, { prefilter_json: JSON.stringify({ ...prefilter, ...(pace ? { pace: paceSummary(pace) } : {}) }) }, clock());
  }
  if (!prefilter.skip && options.prefilter?.mode !== "shadow" && isTrivialChitchatSegment(context.segment, job.chat.last_self_at, clock())) {
    prefilter = { mode: "skip", status: "observed", skip: true, threshold: 1, model: "local_trivial_rule", kind: "chitchat", chitchat: 1, message_count: job.pendingEventIds.length };
  }
  if (prefilter.skip) {
    const plan = planPrefilterSkip(context, {
      chitchat: prefilter.chitchat ?? 0, reason: PREFILTER_SKIP_REASON, truncatedCount: job.truncatedEventIds.length
    });
    try {
      const skipped = applyTriageDecisions(db, {
        job, context, runId: run.id, bundleId: bundle.id, plan, now: clock(),
        runPatch: { output_json: JSON.stringify({ output: null, notes: plan.notes }) }
      });
      recordTriageLedger(db, job.chat, skipped.decisions, skipped.memoryIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateInboxTriageRun(db, run.id, { status: "failed", error: redactSensitiveText(`apply failed: ${message}`) }, clock());
      return { status: "failed", error: message, runId: run.id, plan };
    }
    return { status: "applied", runId: run.id, plan };
  }

  const usage = { model: "", input_tokens: 0, output_tokens: 0 };
  const raw: unknown[] = [];
  let output: TriageOutput | null = null;
  let invalidReason = "";
  let repairs: string[] = [];
  try {
    for (let attempt = 1; attempt <= 2 && output === null; attempt++) {
      signal.throwIfAborted();
      const response = await options.model({
        systemPrompt: triageSystemPrompt(),
        userPrompt: invalidReason ? `${context.text}\n\n上一次输出未通过校验：${invalidReason}。请按 schema 重新输出完整 JSON。` : context.text,
        schema: TRIAGE_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
        schemaId: TRIAGE_SCHEMA_ID, triageRunId: run.id, attempt, signal
      });
      usage.model = response.model ?? usage.model;
      usage.input_tokens += finite(response.inputTokens);
      usage.output_tokens += finite(response.outputTokens);
      raw.push(response.output);
      const parsed = parseTriageOutput(response.output);
      if (parsed.ok) { output = parsed.output; repairs = parsed.repairs.map((repair) => `repaired: ${repair}`); }
      else invalidReason = parsed.error;
    }
    signal.throwIfAborted();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateInboxTriageRun(db, run.id, {
      ...usage, status: "failed", error: redactSensitiveText(signal.aborted ? `interrupted: ${message}` : message)
    }, clock());
    if (signal.aborted) throw error;
    if (error instanceof TriageModelUnavailableError) return { status: "model_unavailable", reason: message, runId: run.id };
    return { status: "failed", error: message, runId: run.id };
  }

  const planned = planTriageDecisions(output, context, { invalidReason, truncatedCount: job.truncatedEventIds.length });
  if (repairs.length > 0) planned.notes.unshift(...repairs);
  // v0.4.0 M2.6：收件箱审议（inbox_review）已拆除——上线后一直在 shadow、95% 判 keep，结论交给主 Pi 按 Matter 处理。
  const plan = planned;
  let applied: ReturnType<typeof applyTriageDecisions>;
  try {
    applied = applyTriageDecisions(db, {
      job, context, runId: run.id, bundleId: bundle.id, plan, now: clock(),
      projectsRequiringConfirmation: options.projectsRequiringConfirmation?.(),
      runPatch: {
        ...usage,
        error: plan.status === "invalid" ? redactSensitiveText(invalidReason) : "",
        output_json: redactSensitiveText(JSON.stringify({ output, notes: plan.notes, raw: output === null ? raw.map(rawPreview) : undefined }))
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateInboxTriageRun(db, run.id, { ...usage, status: "failed", error: redactSensitiveText(`apply failed: ${message}`) }, clock());
    return { status: "failed", error: message, runId: run.id, plan };
  }
  recordTriageLedger(db, job.chat, applied.decisions, applied.memoryIds);
  try { reconcileLatestSelfReply(db, job.chat.id, Math.max(0, ...job.pendingEventIds, ...job.truncatedEventIds, ...context.event_ids)); } catch (error) {
    console.warn(JSON.stringify({ event: "triage_self_reply_reconcile_failed", chat_id: job.chat.id, error: error instanceof Error ? error.message : String(error) }));
  }
  for (const issue of applied.resumedIssues) {
    try { options.onIssueResumed?.(issue); }
    catch (error) { console.warn("[inbox] issue already queued, wake failed", issue.issueId, error); }
  }
  const proposalIds = applied.decisions.map((decision) => decision.proposal_id).filter(Boolean);
  if (proposalIds.length > 0 && options.onProposalsCreated) {
    try { await options.onProposalsCreated(proposalIds); } catch { /* 自动执行失败时提案仍等用户确认 */ }
  }
  if (applied.standingAskIds.length > 0 && options.onStandingAsks) {
    try { await options.onStandingAsks(applied.standingAskIds); } catch { /* 没做成时确认卡仍在 */ }
  }
  if (applied.withdrawNotices.length > 0 && options.onWithdrawNotices) {
    try { await options.onWithdrawNotices(applied.withdrawNotices); } catch { /* 撤销已落库，通知失败不回滚 */ }
  }
  return { status: "applied", runId: run.id, plan };
}

/** TD-7：调用方没给 Soul 摘要时，从 `pi_soul` 确定性提取两节（未保存过 Soul 时默认模板两节都是占位，结果为空）。 */
function withSoulSummary(db: RunnerDatabase, self: TriageSelfProfile | undefined): TriageSelfProfile | undefined {
  if (self?.soulSummary !== undefined) return self;
  const soulSummary = soulTriageSummary(getPiSoul(db).content);
  return soulSummary === "" ? self : { ...self, soulSummary };
}

/** 把 runner 包装成调度器处理器。 */
export function createInboxTriageHandler(db: RunnerDatabase, options: TriageRunnerOptions): InboxTriageHandler {
  return async (job, signal) => {
    const result = await runInboxTriage(db, job, signal, options);
    if (result.status === "applied") return { status: "applied" };
    if (result.status === "model_unavailable") return { status: "model_unavailable", reason: result.reason };
    return { status: "failed", error: result.error };
  };
}

function finite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function rawPreview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return redactSensitiveText(text.slice(0, 4000));
}
