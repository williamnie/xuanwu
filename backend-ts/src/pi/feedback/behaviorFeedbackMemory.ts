/**
 * v0.4.0 M2.4 类别 3：显式改稿、卡片修改指令与明确纠正 → 强偏好沉淀写入记忆。
 *
 * 严格遵循既有记忆安全与权威不变量：
 * - 只经 `BEHAVIOR_FEEDBACK_SOURCE` 写入 `authority='user_explicit'`、`memory_type='user'`；
 * - 经 `reusableMemoryRejection` 拦截密钥、状态快照与非法 kind；
 * - 遵守 `pi_memory_suppressions`：被用户遗忘/禁用后绝不重写；
 * - 相同 key 重复触发仅增加 `occurrence_count`，绝不覆盖其他来源的显式记忆。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import type { InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import type { ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { memorySuppression } from "../../db/repositories/pi/memoryHistory.ts";
import { createPiMemoryItem, getPiMemoryItemByKey, updatePiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import type { ProposalClose } from "../inbox/proposalCloseReason.ts";
import { BEHAVIOR_FEEDBACK_SOURCE, reusableMemoryRejection } from "../memory/memoryPolicy.ts";
import {
  clipFeedbackText,
  proposalChatId,
  proposalProjectId,
  recordBehaviorFeedback,
  shortFeedbackHash,
  type BehaviorFeedbackRecord
} from "./behaviorFeedback.ts";

const MIN_SUBSTANTIVE_CHARS = 4;

/** 类别 3：用户改写回复草稿再发送 → 强偏好沉淀写入记忆。 */
export function recordDraftEditPreference(db: RunnerDatabase, input: {
  proposal: ActionProposalRecord;
  originalDraft: string;
  editedDraft: string;
  actor: string;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const now = input.now ?? new Date();
  const chatId = proposalChatId(input.proposal);
  const chatLabel = chatId > 0 ? (getInboxChat(db, chatId)?.label || `会话#${chatId}`) : "";
  const orig = cleanString(input.originalDraft);
  const next = cleanString(input.editedDraft);
  const substantive = isSubstantiveEdit(orig, next);
  const scope = chatId > 0 ? "inbox_chat" : "global";
  const scopeId = chatId > 0 ? String(chatId) : "runner";
  const memoryContent = substantive
    ? `在${chatLabel ? `「${chatLabel}」` : "该会话"}回复时，用户改写草稿偏好表达为「${clipFeedbackText(next, 140)}」（替代原稿「${clipFeedbackText(orig, 100)}」）`
    : "";
  const memoryId = memoryContent
    ? persistExplicitPreferenceMemory(db, {
      scope,
      scopeId,
      kind: "user_preference",
      content: memoryContent,
      actor: input.actor,
      sourceId: `proposal:${input.proposal.id}`,
      citationType: "action_proposal",
      citationId: input.proposal.id,
      citationLabel: chatLabel ? `${chatLabel} · 改稿偏好` : "回复改稿偏好",
      now
    })
    : "";
  return recordBehaviorFeedback(db, {
    category: "explicit_preference",
    signalKind: "draft_edited",
    subjectRef: `proposal:${input.proposal.id}`,
    inboxChatId: chatId,
    actor: input.actor,
    summary: `改稿发送${chatLabel ? `（${chatLabel}）` : ""}：${clipFeedbackText(next, 120)}`,
    detail: { original: clipFeedbackText(orig, 240), edited: clipFeedbackText(next, 240), substantive },
    memoryId,
    dedupeKey: `explicit_preference:draft_edited:proposal:${input.proposal.id}`,
    now
  });
}

/** 类别 3：用户在卡片上明确给出修改指令（request_changes）→ 强偏好沉淀写入记忆。 */
export function recordCardRevisionPreference(db: RunnerDatabase, input: {
  proposal: ActionProposalRecord;
  instruction: string;
  actor: string;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const now = input.now ?? new Date();
  const chatId = proposalChatId(input.proposal);
  const chatLabel = chatId > 0 ? (getInboxChat(db, chatId)?.label || `会话#${chatId}`) : "";
  const projectId = proposalProjectId(input.proposal);
  const instruction = cleanString(input.instruction);
  const substantive = stripPunctuation(instruction).length >= MIN_SUBSTANTIVE_CHARS;
  const scope = chatId > 0 ? "inbox_chat" : (projectId ? "project" : "global");
  const scopeId = chatId > 0 ? String(chatId) : (projectId || "runner");
  const memoryKind = scope === "project" ? "project_preference" : "user_preference";
  const memoryContent = substantive
    ? `用户修改${chatLabel ? `「${chatLabel}」` : ""}提案时的明确偏好：${clipFeedbackText(instruction, 200)}`
    : "";
  const memoryId = memoryContent
    ? persistExplicitPreferenceMemory(db, {
      scope,
      scopeId,
      kind: memoryKind,
      content: memoryContent,
      actor: input.actor,
      sourceId: `proposal:${input.proposal.id}`,
      citationType: "action_proposal",
      citationId: input.proposal.id,
      citationLabel: chatLabel ? `${chatLabel} · 修改指令` : "卡片修改偏好",
      now
    })
    : "";
  return recordBehaviorFeedback(db, {
    category: "explicit_preference",
    signalKind: "card_revised",
    subjectRef: `proposal:${input.proposal.id}`,
    inboxChatId: chatId,
    projectId,
    actor: input.actor,
    summary: `修改指令：${clipFeedbackText(instruction, 140)}`,
    detail: { instruction: clipFeedbackText(instruction, 300), substantive },
    memoryId,
    dedupeKey: `explicit_preference:card_revised:proposal:${input.proposal.id}:${shortFeedbackHash(instruction)}`,
    now
  });
}

/** 类别 3：用户显式纠正提案（ignore/todo/other 带说明，或 edited 改了项目）→ 强偏好沉淀写入记忆。 */
export function recordProposalCorrectionPreference(db: RunnerDatabase, input: {
  proposal: ActionProposalRecord;
  close: ProposalClose;
  decision: InboxDecisionRecord | null;
  actor: string;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const now = input.now ?? new Date();
  const chatId = input.decision?.inbox_chat_id || proposalChatId(input.proposal);
  const chatLabel = chatId > 0 ? (getInboxChat(db, chatId)?.label || `会话#${chatId}`) : "";
  const note = cleanString(input.close.note);
  const changedProject = input.close.code === "edited" && input.close.project_id !== "" && input.close.project_id !== (input.decision?.project_id ?? "");
  const scope = chatId > 0 ? "inbox_chat" : "global";
  const scopeId = chatId > 0 ? String(chatId) : "runner";

  let memoryContent = "";
  let memoryKind: "workflow" | "user_preference" = "workflow";
  if (changedProject) {
    const oldProj = input.decision?.project_id || "未指定";
    memoryContent = `${chatLabel ? `在「${chatLabel}」中，` : ""}此类事项归属项目 ${input.close.project_id}（而非 ${oldProj}）${note ? `；说明：${clipFeedbackText(note, 100)}` : ""}`;
    memoryKind = "workflow";
  } else if (stripPunctuation(note).length >= 2) {
    const labelMap: Record<string, string> = { ignore: "此类消息不用管", todo: "此类消息应记为待办", other: "用户纠正" };
    const prefix = labelMap[input.close.code] ?? "用户纠正";
    memoryContent = `${chatLabel ? `在「${chatLabel}」中，` : ""}${prefix}：${clipFeedbackText(note, 180)}`;
    memoryKind = input.close.code === "other" ? "user_preference" : "workflow";
  }

  const memoryId = memoryContent
    ? persistExplicitPreferenceMemory(db, {
      scope,
      scopeId,
      kind: memoryKind,
      content: memoryContent,
      actor: input.actor,
      sourceId: `proposal:${input.proposal.id}`,
      citationType: "action_proposal",
      citationId: input.proposal.id,
      citationLabel: chatLabel ? `${chatLabel} · 用户纠正` : "提案纠正偏好",
      now
    })
    : "";

  return recordBehaviorFeedback(db, {
    category: "explicit_preference",
    signalKind: "proposal_corrected",
    subjectRef: `proposal:${input.proposal.id}`,
    inboxChatId: chatId,
    projectId: input.close.project_id || input.decision?.project_id || "",
    actor: input.actor,
    summary: `纠正（${input.close.code}）${note ? `：${clipFeedbackText(note, 120)}` : ""}`,
    detail: {
      code: input.close.code,
      note: clipFeedbackText(note, 240),
      expected_project: input.close.project_id,
      predicted_project: input.decision?.project_id ?? "",
      predicted_conclusion: input.decision?.conclusion ?? ""
    },
    memoryId,
    dedupeKey: `explicit_preference:proposal_corrected:proposal:${input.proposal.id}:${input.close.code}`,
    now
  });
}

/** v0.4.0 M3.4：主人纠正一条事实告知代发 → 强偏好写入记忆（按会话），这个会话以后也不再自动代发。 */
export function recordFactNoticeCorrection(db: RunnerDatabase, input: {
  proposalId: string;
  chatId: number;
  text: string;
  note: string;
  actor: string;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const now = input.now ?? new Date();
  const chatLabel = input.chatId > 0 ? (getInboxChat(db, input.chatId)?.label || `会话#${input.chatId}`) : "";
  const note = cleanString(input.note);
  const content = `${chatLabel ? `在「${chatLabel}」中，` : ""}不要以主人身份自动发这类消息，留草稿给主人：「${clipFeedbackText(input.text, 120)}」${note ? `；主人说：${clipFeedbackText(note, 160)}` : ""}`;
  const memoryId = persistExplicitPreferenceMemory(db, {
    scope: input.chatId > 0 ? "inbox_chat" : "global",
    scopeId: input.chatId > 0 ? String(input.chatId) : "runner",
    kind: "user_preference",
    content,
    actor: input.actor,
    sourceId: `proposal:${input.proposalId}`,
    citationType: "action_proposal",
    citationId: input.proposalId,
    citationLabel: chatLabel ? `${chatLabel} · 纠正代发` : "纠正代发",
    now
  });
  return recordBehaviorFeedback(db, {
    category: "explicit_preference",
    signalKind: "fact_notice_corrected",
    subjectRef: `proposal:${input.proposalId}`,
    inboxChatId: input.chatId,
    actor: input.actor,
    summary: `纠正代发${note ? `：${clipFeedbackText(note, 120)}` : ""}`,
    detail: { text: clipFeedbackText(input.text, 240), note: clipFeedbackText(note, 240) },
    memoryId,
    dedupeKey: `explicit_preference:fact_notice_corrected:proposal:${input.proposalId}`,
    now
  });
}

function persistExplicitPreferenceMemory(db: RunnerDatabase, input: {
  scope: string;
  scopeId: string;
  kind: "user_preference" | "project_preference" | "workflow" | "constraint";
  content: string;
  actor: string;
  sourceId: string;
  citationType: string;
  citationId: string;
  citationLabel: string;
  now: Date;
}): string {
  const sanitized = redactSensitiveText(input.content).trim();
  const normalized = sanitized.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  const memoryKey = `feedback.${input.kind}.${shortFeedbackHash(`${input.scope}:${input.scopeId}:${normalized}`)}`;
  const rejection = reusableMemoryRejection({
    authority: "user_explicit",
    confidence: "high",
    content: sanitized,
    kind: input.kind,
    memoryKey,
    scope: input.scope,
    source: BEHAVIOR_FEEDBACK_SOURCE,
    userAuthorized: true
  });
  if (rejection) return "";
  if (memorySuppression(db, input.scope, input.scopeId, memoryKey)) return "";

  const existing = getPiMemoryItemByKey(db, input.scope, input.scopeId, memoryKey);
  if (existing) {
    if (existing.disabled || existing.source_type !== BEHAVIOR_FEEDBACK_SOURCE) return existing.disabled ? "" : existing.id;
    updatePiMemoryItem(db, existing.id, {
      occurrence_count: existing.occurrence_count + 1,
      last_seen_at: input.now.toISOString()
    }, { now: input.now });
    return existing.id;
  }

  const created = createPiMemoryItem(db, {
    id: `fbmem-${shortFeedbackHash(`${memoryKey}:${input.now.toISOString()}:${crypto.randomUUID()}`)}`,
    scope: input.scope,
    scope_id: input.scopeId,
    kind: input.kind,
    content: sanitized,
    source_type: BEHAVIOR_FEEDBACK_SOURCE,
    source_id: input.sourceId,
    confidence: "high",
    memory_type: "user",
    layer: "long_term",
    authority: "user_explicit",
    authorized_by: input.actor,
    authorized_at: input.now.toISOString(),
    memory_key: memoryKey,
    citation_type: input.citationType,
    citation_id: input.citationId,
    citation_label: input.citationLabel,
    last_seen_at: input.now.toISOString()
  }, { now: input.now });
  return created.id;
}

function isSubstantiveEdit(original: string, edited: string): boolean {
  const a = stripPunctuation(original);
  const b = stripPunctuation(edited);
  return b.length >= MIN_SUBSTANTIVE_CHARS && a !== b;
}

function stripPunctuation(text: string): string {
  return text.normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}
