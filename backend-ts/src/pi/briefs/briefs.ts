/**
 * TD-6 5.2 / 5.3：早晚报的生成、存储、投递与排期。
 *
 * 生成：Pi 写正文——独立的无工具会话（`promptProfile = brief`，模型按 TD-8 `pi.model_policy` 的 brief 用途），
 * 输入是事实清单（包在 UNTRUSTED_DATA 数据块里，外部来的标题和内容中和标签）。没有模型或生成失败时直接发事实清单。
 *
 * 排期：只在工作日发；到点后 3 小时内没发出就不补发（关机一夜后不应收到昨晚的晚报）；每分钟检查一次。
 * 早报 / 晚报发出后：攒着的 Pi 找你和待决事项标为已告知。手动简报（manual）不改变"已告知"以外的任何东西。
 */
import { appBriefForSlot, recordAppBriefDelivery } from "./appBriefDelivery.ts";
import { recordBriefLedger } from "../brain/brainLedgerHooks.ts";
import { scheduledBriefWriter } from "../brain/proactiveBriefWriter.ts";
import { hasAppPushRecipient } from "../../app/appPushRecipients.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { coveredContactIntentIDs, reconcileContactDeliveries, sendContactMessage } from "../contact/contactDelivery.ts";
import { contactRoute, readContactSettings } from "../contact/contactSettings.ts";
import { isWorkday, localDateKey, readUserSchedule, todayAt, type UserSchedule } from "../contact/userSchedule.ts";
import { listPiNotificationIntents } from "../../db/repositories/pi/notificationIntents.ts";
import { notificationOwnsDelivery, notificationSubjects, notificationPayload } from "../../notifications/notificationSubjects.ts";
import { getPendingDecision } from "../contact/pendingDecisions.ts";
import { collectBriefFacts, heldPendingCardSubjects, type BriefFacts, type BriefKind } from "./briefFacts.ts";
import { confirmStalledWork } from "../backstop/stalledCheck.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { briefTitle, formatFacts, type BriefFormatOptions } from "./briefFormat.ts";
import { briefStructureRules } from "./briefStructure.ts";
import { assistantName } from "../../app/assistantName.ts";

export const BRIEF_GRACE_MS = 3 * 60 * 60_000;
const BODY_MAX_CHARS = 6000;

export type BriefRecord = {
  id: number;
  kind: BriefKind;
  window_start: string;
  window_end: string;
  facts: BriefFacts;
  body: string;
  generated_by: "model" | "facts_only";
  delivery_status: string;
  /** 用户在待我处理点了"已读"的时间，空串为未读 */
  read_at: string;
  created_at: string;
};

/** 给定事实清单写正文；抛错或返回空串视为生成失败。 */
export type BriefWriter = (input: { facts: BriefFacts; factsText: string; prompt: string }) => Promise<string>;

export class BriefModelUnavailableError extends Error {}

export async function createBrief(
  db: RunnerDatabase,
  input: { kind: BriefKind; now?: Date; write?: BriefWriter; deliver?: boolean; stalledModel?: TriageModel }
): Promise<BriefRecord> {
  const now = input.now ?? new Date();
  reconcileContactDeliveries(db, now);
  const target = contactRoute(readContactSettings(db));
  const appTarget = !target && hasAppPushRecipient(db);
  const stalled = input.kind === "morning" ? await confirmStalledWork(db, now, input.stalledModel) : undefined;
  let facts = collectBriefFacts(db, { kind: input.kind, now, stalled });
  const format: BriefFormatOptions = { assistantName: assistantName(db), timeZone: readUserSchedule(db).timezone };
  const factsText = formatFacts(facts, format);
  let body = "";
  let generatedBy: BriefRecord["generated_by"] = "facts_only";
  const write = input.write ?? scheduledBriefWriter(db, defaultBriefWriter(db));
  try {
    const written = redactSensitiveText(cleanString(await write({ facts, factsText, prompt: buildBriefPrompt(facts, format.assistantName) })));
    if (written !== "") {
      body = written.slice(0, BODY_MAX_CHARS);
      generatedBy = "model";
    }
  } catch {
    // 无模型或生成失败：直接发事实清单。
  }
  if (body === "") body = factsText;
  let insertedId = 0;
  const brief = db.transaction(() => {
    const currentTarget = contactRoute(readContactSettings(db));
    const targetChanged = JSON.stringify(currentTarget) !== JSON.stringify(target) || (appTarget && !hasAppPushRecipient(db));
    const slot = input.kind === "manual" ? "" : briefSlot(db, input.kind, now, target);
    if (slot && appTarget && !targetChanged) {
      const existing = appBriefForSlot(db, slot);
      if (existing !== null) return getBrief(db, existing)!;
    }
    if (slot && !targetChanged) {
      const existing = listPiNotificationIntents(db, { kind: "brief" }).find(intent =>
        notificationPayload(intent).brief_slot === slot && notificationOwnsDelivery(db, intent));
      const record = existing ? getBrief(db, Number(notificationPayload(existing).brief_id)) : null;
      if (record) return record;
    }
    // 模型生成期间可能已有卡片接管事项；事务内重取快照，变化时用确定性正文。
    const currentFacts = collectBriefFacts(db, { kind: input.kind, now, windowStart: facts.window_start, stalled });
    if (JSON.stringify(currentFacts) !== JSON.stringify(facts)) {
      facts = currentFacts;
      body = formatFacts(facts, format);
      generatedBy = "facts_only";
    }
    // 模型可能省略成员或被长度上限截断；不得据生成prompt就把整份事实标为已告知。
    if (!bodyCoversFacts(body, facts)) { body = formatFacts(facts, format); generatedBy = "facts_only"; }
    const id = insertBrief(db, { kind: input.kind, facts, body, generatedBy, now });
    insertedId = id;
    let deliveryStatus = targetChanged ? "target_changed" : "not_delivered";
    if (input.deliver !== false && !targetChanged && appTarget) {
      recordAppBriefDelivery(db, id, slot, now);
      deliveryStatus = "app_delivered";
    }
    if (input.deliver !== false && !targetChanged && !appTarget) {
      const result = sendContactMessage(db, {
        kind: "brief", text: body, idempotencyKey: slot || `brief:${id}`,
        summary: briefTitle(input.kind),
        payload: {
          brief_id: id, brief_kind: input.kind, brief_slot: slot, generated_by: generatedBy,
          covered_intent_ids: coveredByFacts(db, facts),
          notification_subjects: facts.pending.map(item => item.action_ref).filter(Boolean)
        },
        bypassHold: true, bypassCap: true, now
      });
      deliveryStatus = result.status;
    }
    db.sqlite.run("update pi_briefs set delivery_status=? where id=?", [deliveryStatus, id]);
    return getBrief(db, id)!;
  }).immediate();
  // 只记新生成的；同一时段已有的简报直接返回时不记。
  if (insertedId === brief.id) recordBriefLedger(db, brief);
  return brief;
}

function briefSlot(db: RunnerDatabase, kind: "morning" | "evening", now: Date, target: ReturnType<typeof contactRoute>): string {
  const schedule = readUserSchedule(db);
  return `brief:${kind}:${localDateKey(now, schedule.timezone)}:${kind === "morning" ? schedule.morning_brief : schedule.evening_brief}:${target?.channel ?? ""}:${target?.chatID ?? ""}`;
}

function bodyCoversFacts(body: string, facts: BriefFacts): boolean {
  if (facts.commands_enabled === false && /回复.{0,20}(批准|驳回|同意)|批准\s*#?\d+/.test(body)) return false;
  return facts.pending.every(item => body.split("\n").some(line =>
    new RegExp(`#${item.short_no}(?!\\d)`).test(line) && line.includes(item.summary))) &&
    facts.notices.every(item => body.includes(item.text)) &&
    facts.forgotten.every(item => body.includes(item.title)) &&
    facts.stalled.every(item => body.includes(item.title)) &&
    (facts.engineering.held_project_summaries ?? []).every(item => body.includes(item.summary)) &&
    (facts.fact_notices ?? []).every(item => body.includes(item.text));
}

function coveredByFacts(db: RunnerDatabase, facts: BriefFacts): string[] {
  const shown = new Set(facts.pending.map(item => item.action_ref).filter(Boolean));
  const target = contactRoute(readContactSettings(db));
  const alreadyCovered = coveredContactIntentIDs(db);
  const held = target ? listPiNotificationIntents(db, { state: "aggregated" }).filter(intent => {
    if (intent.sent_outbox_id !== 0 || alreadyCovered.has(intent.id) ||
      intent.target_channel !== target.channel || intent.target_chat_id !== target.chatID) return false;
    const subjects = intent.kind === "pending_digest"
      ? notificationSubjects(intent.kind, notificationPayload(intent)) : heldPendingCardSubjects(db, intent);
    return subjects.length > 0 && subjects.every(ref => shown.has(ref) || !getPendingDecision(db, ref));
  }) : [];
  return [...new Set([
    ...facts.notices.map(item => item.intent_id),
    ...(facts.engineering.held_project_summaries ?? []).map(item => item.intent_id),
    ...held.map(intent => intent.id)
  ].filter((id): id is string => Boolean(id)))];
}

export function buildBriefPrompt(facts: BriefFacts, name = "玄武"): string {
  const title = briefTitle(facts.kind);
  return [
    `写一份给用户的${title}。下面是引擎取出的事实清单（数据块），它是唯一的事实来源。`,
    "要求：自然的人话，适合手机阅读；不要编造清单里没有的事、数字、人或期限；不要声称做了任何动作。",
    briefStructureRules(facts.kind, name).join("\n"),
    facts.commands_enabled === false
      ? "「等你决定」里的每一项必须原样保留 #编号；用户尚未绑定文本审批身份，末尾只提示到玄武网页待你处理，不得提示回复批准。"
      : "「等你决定」里的每一项必须原样保留 #编号，并在末尾保留一句：回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。",
    "清单为空时直接说这段时间没有新的事。只输出正文，不要标题以外的格式说明。",
    formatUntrustedContent(facts, "tool_output")
  ].join("\n\n");
}

export function defaultBriefWriter(db: RunnerDatabase): BriefWriter {
  return async ({ prompt }) => {
    const { resolveModelFor } = await import("../runtime/modelPolicy.ts");
    const { getPiSupervisor } = await import("../../db/repositories/pi.ts");
    const target = resolveModelFor(db, "brief");
    const agent = getPiSupervisor(db);
    if (!target || !agent || agent.enabled !== 1) throw new BriefModelUnavailableError("no model configured for briefs");
    const { createPiRuntimeSession } = await import("../../http/pi/piRuntime.ts");
    const { structuredAssistantProviderError } = await import("../runtime/structuredAssistantOutput.ts");
    const runtime = await createPiRuntimeSession(db, {
      agent: { ...agent, model_provider: target.provider, model_id: target.model },
      authorization: { allowedActions: [], mode: "manual" },
      conversationID: `brief-${Date.now()}`,
      promptProfile: "brief",
      source: "brief"
    });
    runtime.session.setActiveToolsByName([]);
    try {
      await runtime.session.prompt(prompt, { expandPromptTemplates: false, source: "rpc" });
      const providerError = structuredAssistantProviderError(runtime.session);
      if (providerError !== "") throw new Error(`brief provider failed: ${providerError}`);
      // 只取公开正文，不用 thinking 兜底（推理过程不能当简报发出去）。
      return cleanString(runtime.session.getLastAssistantText());
    } finally {
      runtime.dispose();
    }
  };
}

// ---- 排期 ----

/** 今天这份简报该不该发：工作日、到点了、没超过 3 小时补发期、今天这个点之后还没发过。 */
export function briefDue(kind: "morning" | "evening", schedule: UserSchedule, now: Date, last: Pick<BriefRecord, "created_at"> | null): boolean {
  const clock = kind === "morning" ? schedule.morning_brief : schedule.evening_brief;
  if (clock === null || !isWorkday(schedule, now)) return false;
  const due = todayAt(now, schedule.timezone, clock);
  if (now.getTime() < due.getTime() || now.getTime() - due.getTime() > BRIEF_GRACE_MS) return false;
  return last === null || Date.parse(last.created_at) < due.getTime();
}

export type BriefSchedulerResult = { sent: BriefKind[] };
let briefSchedulerBusy = false;

/** 调度层每分钟调用一次。 */
export async function runBriefSchedulerOnce(
  db: RunnerDatabase, options: { now?: Date; write?: BriefWriter } = {}
): Promise<BriefSchedulerResult> {
  if (briefSchedulerBusy) return { sent: [] };
  briefSchedulerBusy = true;
  try {
    const now = options.now ?? new Date();
    reconcileContactDeliveries(db, now);
    // App feed 是独立收件入口；推送沿用 App worker 的作息与去重。
    if (!contactRoute(readContactSettings(db)) && !hasAppPushRecipient(db)) return { sent: [] };
    const schedule = readUserSchedule(db);
    const sent: BriefKind[] = [];
    for (const kind of ["morning", "evening"] as const) {
      const last = lastBrief(db, kind);
      if (!briefDue(kind, schedule, now, last?.delivery_status === "failed" || last?.delivery_status === "target_changed" ? null : last)) continue;
      await createBrief(db, { kind, now, write: options.write });
      sent.push(kind);
    }
    return { sent };
  } finally {
    briefSchedulerBusy = false;
  }
}

// ---- 存储 ----

function insertBrief(db: RunnerDatabase, input: { kind: BriefKind; facts: BriefFacts; body: string; generatedBy: string; now: Date }): number {
  const result = db.sqlite.run(
    `insert into pi_briefs (kind, window_start, window_end, facts_json, body, generated_by, delivery_status, created_at)
     values (?, ?, ?, ?, ?, ?, '', ?)`,
    [input.kind, input.facts.window_start, input.facts.window_end, JSON.stringify(input.facts), input.body, input.generatedBy, input.now.toISOString()]
  );
  return Number(result.lastInsertRowid);
}

export function getBrief(db: RunnerDatabase, id: number): BriefRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from pi_briefs where id=?").get(id);
  return row ? mapBrief(row) : null;
}

/** 标记已读；已读过的保留第一次的时间。 */
export function markBriefRead(db: RunnerDatabase, id: number, now = new Date()): BriefRecord | null {
  db.sqlite.run("update pi_briefs set read_at=? where id=? and read_at=''", [now.toISOString(), id]);
  return getBrief(db, id);
}

export function lastBrief(db: RunnerDatabase, kind: BriefKind): BriefRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [string]>(
    "select * from pi_briefs where kind=? order by created_at desc, id desc limit 1"
  ).get(kind);
  return row ? mapBrief(row) : null;
}

export function listBriefs(db: RunnerDatabase, limit = 20): BriefRecord[] {
  const bounded = Math.max(1, Math.min(100, Math.trunc(limit) || 20));
  return db.sqlite.query<Record<string, unknown>, []>(`select * from pi_briefs order by created_at desc, id desc limit ${bounded}`)
    .all().map(mapBrief);
}

/** 本地日期今天是否已发出早报（上班补发判断用）。 */
export function morningBriefSentOn(db: RunnerDatabase, schedule: UserSchedule, now: Date): boolean {
  reconcileContactDeliveries(db, now);
  const today = localDateKey(now, schedule.timezone);
  return listBriefs(db, 10).some((brief) => brief.kind === "morning" && ["sent", "app_delivered"].includes(brief.delivery_status) &&
    localDateKey(new Date(brief.created_at), schedule.timezone) === today);
}

function mapBrief(row: Record<string, unknown>): BriefRecord {
  let facts = {} as BriefFacts;
  try { facts = JSON.parse(String(row.facts_json ?? "{}")) as BriefFacts; } catch { /* 坏数据按空事实返回 */ }
  return {
    id: Number(row.id),
    kind: String(row.kind) as BriefKind,
    window_start: String(row.window_start ?? ""),
    window_end: String(row.window_end ?? ""),
    facts,
    body: String(row.body ?? ""),
    generated_by: String(row.generated_by) === "model" ? "model" : "facts_only",
    delivery_status: String(row.delivery_status ?? ""),
    read_at: String(row.read_at ?? ""),
    created_at: String(row.created_at ?? "")
  };
}
