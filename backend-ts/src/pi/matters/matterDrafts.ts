/**
 * v0.4.0 M1.4（T7，docs/v0.4.0-m1-design.md D6）：草稿随事实维护与发送前过期拦截。
 *
 * - 发送前检查：`assertDraftFreshForSend` 在两条发送路径（`pi_action_proposal` 与 `im_reply_draft`）上拦截过期草稿，
 *   并广播 `matter.draft_send_blocked` 事件供主 Pi 调度器跳过防抖立即唤醒重写。
 * - 重写与作废：`updateMatterDraft` / `voidMatterDraft` 供主 Pi 的 `draft_update` / `draft_void` 工具直接调用。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getImReplyDraft, rejectImReplyDraft } from "../../db/repositories/imReplyOutbox.ts";
import { getActionProposal, rejectActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { cleanString } from "../../util/values.ts";
import { appendMatterEvent, clearDraftStale, findLink, matterForEntity, MatterError } from "./matterStore.ts";

export const MATTER_DRAFT_SEND_BLOCKED_EVENT = "matter.draft_send_blocked";
export const STALE_DRAFT_BLOCK_MESSAGE = "草稿已过时，正在重写，请稍后再发";
export const MATTER_DRAFT_MAX_LENGTH = 2000;

export type MatterDraftEntityType = "pi_action_proposal" | "im_reply_draft";

export type DraftEventPublisher = {
  publish: (event: { type: string; payload?: string; created_at?: string }) => void;
};

export class StaleDraftError extends Error {
  readonly status = 409;
  readonly entityType: MatterDraftEntityType;
  readonly entityId: string;
  readonly matterId: number | null;
  readonly staleReason: string;

  constructor(input: {
    entityType: MatterDraftEntityType;
    entityId: string;
    matterId: number | null;
    staleReason: string;
  }) {
    super(STALE_DRAFT_BLOCK_MESSAGE);
    this.name = "StaleDraftError";
    this.entityType = input.entityType;
    this.entityId = input.entityId;
    this.matterId = input.matterId;
    this.staleReason = input.staleReason;
  }
}

/**
 * 发送前检查：草稿在 matter_links 上标了 stale_at 就拒绝发送，
 * 并通知总线立即唤醒主 Pi（跳过防抖窗口）加速重写。
 */
export function assertDraftFreshForSend(
  db: RunnerDatabase,
  entityType: MatterDraftEntityType,
  entityId: string | number,
  options: { bus?: DraftEventPublisher; onStaleBlocked?: (matterId: number) => void; now?: Date } = {}
): void {
  const id = String(entityId).trim();
  if (!id) return;
  const link = findLink(db, entityType, id);
  if (!link || link.role !== "draft" || link.stale_at === "") return;
  const matterId = matterForEntity(db, entityType, id);
  if (matterId !== null) {
    // 若原事实事件已走过 fallback（不再有 pending 事件），补写一条去重的 draft_send_blocked，
    // 确保 事项会话运行时（runtime/matterSessions.startup.ts） 立即唤醒主 Pi 时能真正触发重写，而不是返回 idle 卡死。
    const hasPending = Boolean(db.sqlite.query(
      "select 1 from matter_events where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending' limit 1"
    ).get(matterId));
    if (!hasPending) {
      appendMatterEvent(db, {
        matterId,
        kind: "draft_send_blocked",
        dedupeKey: `draft_send_blocked:${entityType}:${id}:${link.stale_at}`,
        payload: { entity_type: entityType, entity_id: id, stale_reason: link.stale_reason },
        needsDecision: true,
        now: options.now
      });
    }
    options.onStaleBlocked?.(matterId);
  }
  options.bus?.publish({
    type: MATTER_DRAFT_SEND_BLOCKED_EVENT,
    payload: JSON.stringify({
      matter_id: matterId,
      entity_type: entityType,
      entity_id: id,
      reason: link.stale_reason
    }),
    created_at: (options.now ?? new Date()).toISOString()
  });
  throw new StaleDraftError({
    entityType,
    entityId: id,
    matterId,
    staleReason: link.stale_reason
  });
}

export type UpdateMatterDraftInput = {
  draftId: string | number;
  entityType?: MatterDraftEntityType;
  text: string;
  actor?: string;
  now?: Date;
};

export type UpdateMatterDraftResult = {
  entity_type: MatterDraftEntityType;
  draft_id: string;
  matter_id: number | null;
  text: string;
  cleared_stale: boolean;
};

/** 重写挂在 Matter 上的回复草稿并清除 stale 标记（供主 Pi `draft_update` 工具调用）。 */
export function updateMatterDraft(db: RunnerDatabase, input: UpdateMatterDraftInput): UpdateMatterDraftResult {
  const text = input.text.trim();
  if (!text) throw new MatterError("draft text is required");
  if (text.length > MATTER_DRAFT_MAX_LENGTH) throw new MatterError(`draft text exceeds ${MATTER_DRAFT_MAX_LENGTH} characters`);
  const resolved = resolveDraftTarget(db, input.draftId, input.entityType);
  const now = input.now ?? new Date();
  const at = now.toISOString();
  const actor = cleanString(input.actor) || "pi_main";

  return db.sqlite.transaction(() => {
    if (resolved.entityType === "pi_action_proposal") {
      const proposal = getActionProposal(db, resolved.draftId);
      if (!proposal) throw new MatterError(`draft proposal ${resolved.draftId} not found`);
      if (proposal.status !== "proposed") throw new MatterError("only proposed reply drafts can be updated");
      const action = proposal.actions[0];
      if (proposal.actions.length !== 1 || action?.type !== "message.reply_draft") {
        throw new MatterError("proposal is not a reply draft");
      }
      updateActionProposalActions(db, proposal.id, [{
        ...action,
        payload: { ...action.payload, draft: text, content: text, text }
      }]);
    } else {
      const id = Number(resolved.draftId);
      const draft = getImReplyDraft(db, id);
      if (!draft) throw new MatterError(`im reply draft ${resolved.draftId} not found`);
      if (draft.status !== "pending") throw new MatterError("only pending im reply drafts can be updated");
      db.sqlite.run("update im_reply_drafts set content = ?, updated_at = ? where id = ?", [text, at, id]);
    }
    const cleared = clearDraftStale(db, resolved.entityType, resolved.draftId);
    const matterId = matterForEntity(db, resolved.entityType, resolved.draftId);
    if (matterId !== null) {
      appendMatterEvent(db, {
        matterId,
        kind: "draft_updated",
        dedupeKey: `draft_updated:${resolved.entityType}:${resolved.draftId}:${at}:${crypto.randomUUID().slice(0, 8)}`,
        payload: { entity_type: resolved.entityType, entity_id: resolved.draftId, actor, cleared_stale: cleared },
        needsDecision: false,
        now
      });
    }
    return {
      entity_type: resolved.entityType,
      draft_id: resolved.draftId,
      matter_id: matterId,
      text,
      cleared_stale: cleared
    };
  })();
}

export type VoidMatterDraftInput = {
  draftId: string | number;
  entityType?: MatterDraftEntityType;
  reason: string;
  actor?: string;
  now?: Date;
};

export type VoidMatterDraftResult = {
  entity_type: MatterDraftEntityType;
  draft_id: string;
  matter_id: number | null;
  reason: string;
  cleared_stale: boolean;
};

/** 作废挂在 Matter 上的过时/不再需要发送的草稿（供主 Pi `draft_void` 工具调用）。 */
export function voidMatterDraft(db: RunnerDatabase, input: VoidMatterDraftInput): VoidMatterDraftResult {
  const reason = input.reason.trim();
  if (!reason) throw new MatterError("void reason is required");
  const resolved = resolveDraftTarget(db, input.draftId, input.entityType);
  const now = input.now ?? new Date();
  const at = now.toISOString();
  const actor = cleanString(input.actor) || "pi_main";

  return db.sqlite.transaction(() => {
    if (resolved.entityType === "pi_action_proposal") {
      const proposal = getActionProposal(db, resolved.draftId);
      if (!proposal) throw new MatterError(`draft proposal ${resolved.draftId} not found`);
      if (proposal.status === "approved") throw new MatterError("approved draft cannot be voided");
      if (proposal.status === "proposed") {
        rejectActionProposal(db, proposal.id, actor, reason);
        db.sqlite.run("update pi_action_proposals set resolution = 'draft_unused', updated_at = ? where id = ?", [at, proposal.id]);
      }
    } else {
      rejectImReplyDraft(db, Number(resolved.draftId), { reason, timestamp: now });
    }
    const cleared = clearDraftStale(db, resolved.entityType, resolved.draftId);
    const matterId = matterForEntity(db, resolved.entityType, resolved.draftId);
    if (matterId !== null) {
      appendMatterEvent(db, {
        matterId,
        kind: "draft_voided",
        dedupeKey: `draft_voided:${resolved.entityType}:${resolved.draftId}:${at}:${crypto.randomUUID().slice(0, 8)}`,
        payload: { entity_type: resolved.entityType, entity_id: resolved.draftId, actor, reason },
        needsDecision: false,
        now
      });
    }
    return {
      entity_type: resolved.entityType,
      draft_id: resolved.draftId,
      matter_id: matterId,
      reason,
      cleared_stale: cleared
    };
  })();
}

function resolveDraftTarget(
  db: RunnerDatabase,
  draftId: string | number,
  explicitType?: MatterDraftEntityType
): { entityType: MatterDraftEntityType; draftId: string } {
  const id = String(draftId).trim();
  if (!id) throw new MatterError("draft id is required");
  if (explicitType) return { entityType: explicitType, draftId: id };
  if (getActionProposal(db, id)) return { entityType: "pi_action_proposal", draftId: id };
  if (/^[0-9]+$/.test(id) && getImReplyDraft(db, Number(id))) return { entityType: "im_reply_draft", draftId: id };
  throw new MatterError(`draft ${id} not found`);
}
