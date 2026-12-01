import { existsSync, renameSync } from "node:fs";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent, getPiConversation } from "../../db/repositories/pi.ts";
import { HttpError } from "../errors.ts";
import { resolvePiConversationSessionFile } from "./piConversationTranscript.ts";
import { activePiRuns } from "./piConversationView.ts";
import { bt } from "../../i18n/text.ts";

export type PiConversationResetResult = {
  conversation_id: string;
  reset: boolean;
  archived_file: string;
};

/**
 * 让一条对话从空历史重新开始，对话 id、标题、绑定的项目都不变。
 *
 * 旧会话文件改名归档（`<原文件>.archived-<时间>`），不删除；数据库里的 session_file 不动，
 * 下一回合 Pi SDK 在同一路径上打开不存在的文件，就是一个新会话。正在跑回合的对话不能重置。
 */
export function resetPiConversationSession(
  db: RunnerDatabase,
  id: string,
  now: Date = new Date()
): PiConversationResetResult {
  const conversation = getPiConversation(db, id);
  if (!conversation) throw new HttpError(404, bt("b.http.pi.piConversationReset.1"));
  if (activePiRuns.has(id)) {
    throw new HttpError(409, bt("b.http.pi.piConversationReset.2"));
  }
  const file = resolvePiConversationSessionFile(conversation.session_file);
  if (file === "" || !existsSync(file)) return { conversation_id: id, reset: false, archived_file: "" };
  const archived = `${file}.archived-${now.toISOString().replace(/[:.]/g, "-")}`;
  renameSync(file, archived);
  createPiActionEvent(db, {
    action_id: `conversation-reset:${id}:${now.toISOString()}`,
    actor: "user",
    conversation_id: id,
    decision: "reset",
    event_type: "conversation_session_reset",
    payload_json: JSON.stringify({ archived_file: archived }),
    reason: "conversation history reset; old session file archived"
  });
  return { conversation_id: id, reset: true, archived_file: archived };
}
