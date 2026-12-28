import { Database } from "bun:sqlite";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import { agyTranscript as agyFile } from "../../providers/antigravity/openWindow.ts";

export { agyFile };

type Row = Record<string, any>;

/** agy 存的一行换成 Claude 那种样子，后面就不用再分一家。命令输出、系统说的、它怎么想的都不要。 */
export function agyRow(row: Row): Row[] {
  const say = (role: "user" | "assistant", content: string, more: Row = {}) => content.trim() ? [{ type: role, timestamp: row.created_at, message: { role, content, ...more } }] : [];
  const content = typeof row.content === "string" ? row.content : "";
  // 主人打的字包在 USER_REQUEST 里，后面跟着程序塞的时间、设置。
  if (row.type === "USER_INPUT" && row.source === "USER_EXPLICIT") return say("user", /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content, Array.isArray(row.media) ? { media: row.media.map((one: Row) => String(one?.uri ?? "")) } : {});
  if (row.type === "PLANNER_RESPONSE") return say("assistant", content, { stop_reason: row.tool_calls?.length ? "tool_use" : "end_turn" });
  return [];
}

const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
/** 主人发给 agy 的图。只认这段会话自己的上传目录里真有的，太大的不带。 */
export function agyImage(file: string, uri: string, room: number): string {
  try {
    const path = realpathSync(uri.replace(/^file:\/\//, "")), own = realpathSync(join(dirname(file), "../../.user_uploaded")), kind = IMAGES[extname(path).toLowerCase()];
    if (!kind || !path.startsWith(own + sep) || statSync(path).size * 4 / 3 + 40 > room) return "";
    return `data:${kind};base64,${readFileSync(path).toString("base64")}`;
  } catch { return ""; }
}

/** 这一轮已经停了。主人按 Esc 打断时 agy 不叫 hook，只在它自己的会话总表里写着。 */
export function agyIdle(home: string, id: string, promptAt: number): boolean {
  const path = join(home, ".gemini/antigravity-cli/conversation_summaries.db");
  if (!existsSync(path)) return false;
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    const row = db.query<{ status: string; at: string }, [string]>("select status, last_user_input_time as at from conversation_summaries where conversation_id = ?").get(id);
    // 表里的时间是这一轮的才算，刚开工时还留着上一轮的。hook 记的时间稍晚一点。
    return row?.status === "CASCADE_RUN_STATUS_IDLE" && Date.parse(row.at.replace(" ", "T").replace(/(\.\d{3})\d*/, "$1")) >= promptAt - 10_000;
  } catch { return false; } finally { db?.close(); }
}
