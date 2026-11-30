/**
 * 手机对话里玄武一次回复调用过的工具（2026-11-30）。回合进行中随回复一起写入，
 * 信息流把它们作为消息的 tools 带给 App，折叠在回复上方；只存名字、参数摘要和状态。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { ToolActivity } from "../pi/runtime/toolActivity.ts";

/** 一条回复最多带多少条工具记录进信息流（多了只留最近的，计数仍按实际）。 */
export const APP_MESSAGE_TOOLS_MAX = 100;

export function saveAppMessageTools(db: RunnerDatabase, messageId: string, tools: ToolActivity[]): void {
  db.transaction(() => {
    db.sqlite.run("delete from app_message_tools where message_id=?", [messageId]);
    tools.slice(-APP_MESSAGE_TOOLS_MAX).forEach((tool, position) => db.sqlite.run(
      "insert into app_message_tools (message_id, position, call_id, name, label, state) values (?, ?, ?, ?, ?, ?)",
      [messageId, position, tool.id, tool.name, tool.label, tool.state]));
  })();
}

export function listAppMessageTools(db: RunnerDatabase, messageIds: string[]): Map<string, ToolActivity[]> {
  const result = new Map<string, ToolActivity[]>();
  if (!messageIds.length) return result;
  const rows = db.sqlite.query<{ message_id: string; call_id: string; name: string; label: string; state: ToolActivity["state"] }, string[]>(
    `select message_id, call_id, name, label, state from app_message_tools where message_id in (${messageIds.map(() => "?").join(",")}) order by message_id, position`
  ).all(...messageIds);
  for (const row of rows) {
    const list = result.get(row.message_id) ?? [];
    list.push({ id: row.call_id, name: row.name, label: row.label, state: row.state });
    result.set(row.message_id, list);
  }
  return result;
}
