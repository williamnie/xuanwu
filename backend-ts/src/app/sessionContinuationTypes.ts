export const SESSION_CONTINUATION_VERSION = 1;
export const EXTERNAL_AGENTS = ["claude", "codex", "pi-coding-agent", "antigravity"] as const;
export type ExternalAgent = (typeof EXTERNAL_AGENTS)[number];
export type ContinuationStatus = "sending" | "delivered" | "running" | "completed" | "failed" | "waiting_approval";
export type SessionTarget = { agent: ExternalAgent; session_id: string; cwd: string };
/** held_by：电脑上谁开着这段会话、占着 Codex 写锁，玄武因此不发。 */
export type ContinuationCapability = { can_reply: boolean; reason?: string; delivery?: "live" | "resume"; busy?: boolean; held_by?: "app" | "terminal" };
export type ContinuationUpdate = { message_id: string; status: ContinuationStatus; turn_id?: string; text?: string; reason?: string };
export type ContinuationInput = SessionTarget & { message_id: string; text: string };
export interface SessionContinuationExecutor {
  inspect(target: SessionTarget): Promise<ContinuationCapability>;
  send(input: ContinuationInput, emit: (update: ContinuationUpdate) => void): Promise<ContinuationUpdate>;
  status?(messageId: string): Promise<ContinuationUpdate | null>;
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
    && (update.turn_id === undefined || typeof update.turn_id === "string" && update.turn_id.length <= 200);
}
