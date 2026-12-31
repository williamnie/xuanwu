import type { Database } from "bun:sqlite";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Host } from "../../package.ts";
import { MATTER_VERSION, type ChatFact, type Evidence } from "../../matters/contracts.ts";

type Channel = { id: number; key: string; type: string };
type Stored = { sender: string; name: string; body: string; chat: number; mine: number; source: string; at: number };

/** 主库只收引用。插件内的发件人与原文必须仍属于当前账号，断线重放也不能换账号。 */
export function chatRelay(db: Database, source: string, account: () => string | undefined,
  allowed: (channel: number, sender: string, name: string) => boolean) {
  db.run("create table if not exists matter_sources (native text primary key,account text not null,forwarded integer not null default 0)");
  let observe: Host["chatEvent"];
  function read(native: string, active: string) {
    const row = db.query(`select m.*,c.key chat_key,c.type chat_type from matter_sources a join messages m on m.source=a.native
      join chats c on c.id=m.chat where a.native=? and a.account=?`).get(native, active) as (Stored & { chat_key: string; chat_type: string }) | null;
    if (!row || !allowed(row.chat, row.sender, row.name)) return;
    return row;
  }
  function forward(native: string, active: string, now: number) {
    if (!observe || active !== account()) return;
    const row = read(native, active);
    if (!row) return;
    const other = row.mine && row.chat_type === "direct" ? db.query(`select distinct sender from messages m join matter_sources a
      on a.native=m.source where m.chat=? and m.mine=0 and a.account=? limit 2`).all(row.chat, active) as {sender: string}[] : [];
    const fact: ChatFact = {
      v: MATTER_VERSION, source, accountKey: active, kind: "chat", chatKey: row.chat_key, nativeId: native, revision: "1",
      origin: row.mine === 2 ? "delegated" : row.mine ? "owner" : "other", actorKey: row.sender,
      recipientKey: row.mine ? other.length === 1 ? other[0].sender : null : active,
      occurredAt: row.at, receivedAt: now, direction: row.mine ? "outgoing" : "incoming",
      ref: source + ":" + native, text: row.body,
    };
    const fast = observe(fact);
    db.query("update matter_sources set forwarded=1 where native=? and account=?").run(native, active);
    return fast;
  }
  return {
    connect(host: Host) { observe = host.chatEvent; },
    record(line: SourceEventLine, chat: Channel, now: number) {
      const active = account();
      if (!active || !line.id?.trim() || !line.sender.key?.trim() || line.sender.key.startsWith("name:")
        || line.truncated || line.hints.truncated || !allowed(chat.id, line.sender.key, line.sender.name)) return;
      db.query("insert or ignore into matter_sources(native,account) values(?,?)").run(line.id, active);
      return forward(line.id, active, now);
    },
    recover(active: string, now: number) {
      const missed = db.query("select native from matter_sources where account=? and forwarded=0").all(active) as {native:string}[];
      for (const row of missed) forward(row.native, active, now);
    },
    refs(rows: Stored[]): Evidence[] {
      return rows.flatMap(r => {
        const saved = db.query("select account from matter_sources where native=?").get(r.source) as {account:string} | null;
        return saved && saved.account === account() ? [{ source, accountKey: saved.account, nativeId: r.source, revision: "1", kind: "chat" }] : [];
      });
    },
    text(plugin: string, who: string, native: string) {
      if (plugin === source && account() === who) return read(native, who)?.body;
    },
  };
}
