import type { RunnerDatabase } from "../../database.ts";
import { jsonObject } from "../intakeRunSupport.ts";
import { listPiActionEvents, type PiAction } from "./actions.ts";

export function proposalActionRef(db: RunnerDatabase, action: Pick<PiAction, "id" | "idempotency_key">) {
  const key = action.idempotency_key;
  if (!key.startsWith("action-proposal:")) return null;
  if (key.includes(":retry:")) {
    // 每一代重试都保存了原始提案及动作 ID，直接读取审计也能处理 ID 中的冒号。
    const [event] = listPiActionEvents(db, { actionId: action.id, eventType: "proposal_retry" });
    if (event) {
      const { proposal_id, action_id, retry_of } = jsonObject(event.payload_json);
      if (typeof proposal_id !== "string" || typeof action_id !== "string" ||
          key !== `action-proposal:${proposal_id}:${action_id}:retry:${retry_of}`) return null;
      return { proposalId: proposal_id, actionId: action_id };
    }
  }
  const match = /^action-proposal:(.+):([^:]+)$/.exec(key);
  return match ? { proposalId: match[1]!, actionId: match[2]! } : null;
}
