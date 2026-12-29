import type { AppAgentSession } from "../../../backend-ts/src/app/appSessionContract.ts";
import { targetOf } from "./agentList.ts";

type Mark = [string, number];
type Detail = Pick<AppAgentSession, "id" | "subject_key" | "last_active_at" | "turns" | "messages">;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

// 只确认眼前这份详情里的回复。慢请求返回时，新一轮可能已先推到侧栏。
function displayed(session: Detail, at: number) {
  const message = session.messages?.at(-1);
  if (message && Date.parse(message.updated_at) === at) {
    if (message.status === "waiting_approval" || message.status === "failed") return true;
    if (message.status === "completed") {
      const last = session.turns.at(-1);
      if (!last?.assistant) return false;
      return message.turn_seq ? last.seq >= message.turn_seq : Date.parse(last.at) >= Date.parse(message.created_at);
    }
  }
  return Date.parse(session.last_active_at) === at && !!session.turns.at(-1)?.assistant;
}

/** 桌面已读与待办各记各的。按中枢保存首次连接时间和最近看过的会话，不存标题、正文。 */
export function agentUnread(storage?: Storage) {
  let key = "", since = 0;
  const seen = new Map<string, number>(), unread = new Map<string, number>();
  function save() {
    try {
      (storage ?? localStorage).setItem(key, JSON.stringify({ since, seen: [...seen] }));
    } catch { /* 存储不可用时只记在窗口里。 */ }
  }
  function connect(name: string, now: number) {
    key = name;
    since = now;
    seen.clear();
    try {
      const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? "null");
      if (Number.isSafeInteger(saved?.since) && Array.isArray(saved.seen)) {
        since = saved.since;
        for (const mark of saved.seen) {
          if (Array.isArray(mark) && typeof mark[0] === "string" && Number.isSafeInteger(mark[1])) seen.set(mark[0], mark[1]);
        }
        return;
      }
    } catch { /* 忽略损坏的记录。 */ }
    save();
  }
  return {
    unread,
    update(instance: string | undefined, marks: Mark[] | undefined, now: number) {
      unread.clear();
      if (!marks) return unread;
      const name = "xuanwu:last-agent:" + (instance ?? "local");
      if (key !== name) connect(name, now);
      for (const [id, at] of marks) {
        if (at > (seen.get(id) ?? since)) unread.set(id, at);
      }
      return unread;
    },
    read(session: Detail) {
      const id = targetOf(session), at = unread.get(id);
      if (!at || !displayed(session, at)) return false;
      unread.delete(id);
      seen.delete(id);
      seen.set(id, at);
      if (seen.size > 200) seen.delete(seen.keys().next().value!);
      save();
      return true;
    },
  };
}
