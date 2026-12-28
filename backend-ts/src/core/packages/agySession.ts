import { join } from "node:path";

type Row = Record<string, any>;

/** agy 把一段对话存在哪。full 那份没有截短过。 */
export const agyFile = (home: string, id: string) => join(home, ".gemini/antigravity-cli/brain", id, ".system_generated/logs/transcript_full.jsonl");

/** agy 存的一行换成 Claude 那种样子，后面就不用再分一家。命令输出、系统说的、它怎么想的都不要。 */
export function agyRow(row: Row): Row[] {
  const say = (role: "user" | "assistant", content: string, more: Row = {}) => content.trim() ? [{ type: role, timestamp: row.created_at, message: { role, content, ...more } }] : [];
  const content = typeof row.content === "string" ? row.content : "";
  // 主人打的字包在 USER_REQUEST 里，后面跟着程序塞的时间、设置。
  if (row.type === "USER_INPUT" && row.source === "USER_EXPLICIT") return say("user", /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content);
  if (row.type === "PLANNER_RESPONSE") return say("assistant", content, { stop_reason: row.tool_calls?.length ? "tool_use" : "end_turn" });
  return [];
}
