import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiConversation } from "../../db/repositories/pi.ts";
import type { RuntimeSessionInput } from "../../http/pi/piRuntime.ts";
import { resolvePiConversationSessionFile } from "../../http/pi/piConversationTranscript.ts";
import { neutralize } from "../inbox/triageContext.ts";

/** 检索辅助文本，不把历史重新注入对话。同步提示词构建只读取有界文件尾。 */
export function runtimeMemoryTask(db: RunnerDatabase, input: RuntimeSessionInput): string | undefined {
  const current = input.sourceTurn?.userPrompt || input.memoryQuery;
  if (!["chat", "proactive"].includes(input.promptProfile)) return current;
  const file = getPiConversation(db, input.conversationID)?.session_file || input.sessionFile;
  const history = file ? recentConversationText(file) : "";
  return neutralize([current, history].filter(Boolean).join("\n"));
}

function recentConversationText(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(resolvePiConversationSessionFile(file), "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return "";
    const length = Math.min(stat.size, 1024 * 1024);
    const bytes = Buffer.alloc(length);
    const read = readSync(fd, bytes, 0, length, stat.size - length);
    const lines = bytes.subarray(0, read).toString("utf8").split("\n");
    if (stat.size > length) lines.shift(); // 丢弃不完整的首行。
    const turns: string[] = [];
    let assistant = "";
    for (const line of lines.reverse()) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const message = entry?.message;
      if (entry?.type !== "message" || !["user", "assistant"].includes(message?.role)) continue;
      const content = message.content;
      const text = typeof content === "string" ? content : Array.isArray(content)
        ? content.filter(block => block?.type === "text" && typeof block.text === "string")
          .map(block => block.text).join("\n") : "";
      if (message.role === "assistant") {
        assistant = `${text}\n${assistant}`.slice(0, 500);
      } else {
        turns.push(`${text.slice(0, 500)}\n${assistant}`);
        assistant = "";
        if (turns.length === 3) break;
      }
    }
    return turns.join("\n"); // 最近一轮优先，沿用检索器的总文本/词数预算。
  } catch {
    return ""; // 会话已迁走、不可读或缺失时只用当前输入。
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
