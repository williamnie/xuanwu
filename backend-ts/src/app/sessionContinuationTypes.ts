import type { ReplyModel, ReplySettings } from "./sessionReplySettings.ts";
import { isApprovalPrompt, type ApprovalPrompt } from "../providers/core/approvalPrompt.ts";
export const SESSION_CONTINUATION_VERSION = 1;
export const EXTERNAL_AGENTS = ["claude", "codex", "pi-coding-agent", "antigravity"] as const;
export type ExternalAgent = (typeof EXTERNAL_AGENTS)[number];
export type ContinuationStatus = "sending" | "delivered" | "running" | "completed" | "failed" | "waiting_approval";
export type SessionTarget = { agent: ExternalAgent; session_id: string; cwd: string };
/** held_by：电脑上谁开着这段会话、占着 Codex 写锁，玄武因此不发。 */
export type ContinuationCapability = { models?: ReplyModel[]; directSettings?: ReplySettings; can_reply: boolean; reason?: string; delivery?: "live" | "resume"; busy?: boolean; held_by?: "app" | "terminal" };
/** approval：waiting_approval 时 agent 原生的授权请求，App / 桌宠据此弹出作答。 */
export type ContinuationUpdate = { message_id: string; status: ContinuationStatus; turn_id?: string; text?: string; reason?: string; approval?: ApprovalPrompt };
/** 对续聊里那条授权的回答：option 是 approval.options 里的 id。 */
export type ContinuationApprovalAnswer = { message_id: string; approval_id: string; option: string };
export type ContinuationInput = SessionTarget & { message_id: string; text: string; settings?: ReplySettings; images?: string[] };
export interface SessionContinuationExecutor {
  inspect(target: SessionTarget, composer?: boolean): Promise<ContinuationCapability>;
  send(input: ContinuationInput, emit: (update: ContinuationUpdate) => void): Promise<ContinuationUpdate>;
  status?(messageId: string): Promise<ContinuationUpdate | null>;
  approve?(answer: ContinuationApprovalAnswer): Promise<void>;
}

export function sessionOwner(deviceId: string): "local" | string | null {
  const match = /^session-hook:(local|node_[A-Za-z0-9_-]+):[A-Za-z0-9-]+$/.exec(deviceId);
  return match?.[1] ?? null;
}

export function isContinuationUpdate(value: unknown): value is ContinuationUpdate {
  if (!value || typeof value !== "object") return false;
  const update = value as Record<string, unknown>;
  return typeof update.message_id === "string" && /^[0-9a-f-]{36}$/i.test(update.message_id)
    && ["sending", "delivered", "running", "completed", "failed", "waiting_approval"].includes(String(update.status))
    && (update.text === undefined || typeof update.text === "string" && update.text.length <= 200_000)
    && (update.reason === undefined || typeof update.reason === "string" && update.reason.length <= 2000)
    && (update.turn_id === undefined || typeof update.turn_id === "string" && update.turn_id.length <= 200)
    && (update.approval === undefined || isApprovalPrompt(update.approval));
}

export function isContinuationApprovalAnswer(value: unknown): value is ContinuationApprovalAnswer {
  if (!value || typeof value !== "object") return false;
  const answer = value as Record<string, unknown>;
  return typeof answer.message_id === "string" && /^[0-9a-f-]{36}$/i.test(answer.message_id)
    && typeof answer.approval_id === "string" && answer.approval_id.length > 0 && answer.approval_id.length <= 400
    && typeof answer.option === "string" && answer.option.length > 0 && answer.option.length <= 200;
}
