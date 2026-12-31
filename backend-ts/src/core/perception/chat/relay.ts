import type { Database } from "bun:sqlite";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Host } from "../../package.ts";
import { MATTER_VERSION, type ChatFact, type Evidence } from "../../matters/contracts.ts";

type Channel = { id: number; key: string; type: string };
type Stored = { sender: string; name: string; body: string; chat: number; mine: number; source: string; at: number };
type Found = Stored & { chat_key: string; recipient: string | null; forwarded: number; origin: number | null };

/** 主库只收引用。插件负责原件和首次接收时的账号、发件方向、收件人，重放不从后来的聊天猜。 */
export function chatRelay(db: Database, source: string, account: () => string | undefined,
  allowed: (channel: number, sender: string, name: string) => boolean) {
  db.run("create table if not exists matter_sources (native text primary key,account text not null,forwarded integer not null default 0)");
  for (const [field, type] of [["recipient", "text"], ["origin", "integer"]]) {
    if (!db.query("select 1 from pragma_table_info('matter_sources') where name=?").get(field))
      db.run(`alter table matter_sources add column ${field} ${type}`);
  }
  let observe: Host["chatEvent"], report: Host["chatCoverage"];
  function read(native: string, active: string) {
    const row = db.query(`select m.*,c.key chat_key,a.recipient,a.forwarded,a.origin from matter_sources a join messages m on m.source=a.native
      join chats c on c.id=m.chat where a.native=? and a.account=?`).get(native, active) as Found | null;
    if (!row || row.origin != null && row.origin !== row.mine || !allowed(row.chat, row.sender, row.name)) return;
    return row;
  }
  function forward(native: string, active: string, now: number) {
    if (!observe || active !== account()) return;
    const row = read(native, active);
    if (!row || row.forwarded) return;
    const fact: ChatFact = {
      v: MATTER_VERSION, source, accountKey: active, kind: "chat", chatKey: row.chat_key, nativeId: native, revision: "1",
      origin: row.mine === 2 ? "delegated" : row.mine ? "owner" : "other", actorKey: row.sender,
      recipientKey: row.mine ? row.recipient : active,
      occurredAt: row.at, receivedAt: now, direction: row.mine ? "outgoing" : "incoming",
      ref: source + ":" + native, text: row.body,
    };
    let fast;
    try { fast = observe(fact); }
    catch { return; } // 主库未确认；本地待转发标记和未送的原消息保留。
    db.query("update matter_sources set forwarded=1 where native=? and account=?").run(native, active);
    return fast;
  }
  return {
    connect(host: Host) { observe = host.chatEvent; report = host.chatCoverage; },
    disconnect() { observe = undefined; report = undefined; },
    gap(from: number) {
      const active = account(), update = report, generation = crypto.randomUUID();
      const keys = new Map<number, string>();
      if (active && update && Number.isSafeInteger(from) && from > 0) {
        const channels = db.query(`select distinct c.id,c.key,m.sender,m.name from matter_sources a join messages m on m.source=a.native
          join chats c on c.id=m.chat where a.account=? and a.forwarded=1`).all(active) as
          { id: number; key: string; sender: string; name: string }[];
        for (const c of channels) {
          if (keys.has(c.id) || !allowed(c.id, c.sender, c.name)) continue;
          if (update({ account: active, chat: c.key, generation, from, through: null })) keys.set(c.id, c.key);
        }
      }
      return (id: number, through: number) => {
        const chat = keys.get(id);
        if (!chat || !active || !update || account() !== active || report !== update) return;
        if (db.query(`select 1 from matter_sources a join messages m on m.source=a.native
          where a.account=? and m.chat=? and a.forwarded=0 limit 1`).get(active, id)) return false;
        return update({ account: active, chat, generation, from, through });
      };
    },
    priorAccounts: () => (db.query("select distinct account from matter_sources limit 2").all() as { account: string }[]).map(r => r.account),
    record(line: SourceEventLine, chat: Channel, now: number, write: () => void) {
      const active = account();
      if (!active || !line.id?.trim() || !line.sender.key?.trim() || line.sender.key.startsWith("name:")
        || line.truncated || line.hints.truncated || !allowed(chat.id, line.sender.key, line.sender.name)) return write();
      db.transaction(() => {
        write();
        const peers = line.is_self && chat.type === "direct" ? db.query(`select distinct sender from messages m join matter_sources a
          on a.native=m.source where m.chat=? and m.mine=0 and a.account=? limit 2`).all(chat.id, active) as {sender: string}[] : [];
        const recipient = peers.length === 1 ? peers[0].sender : null;
        db.query(`insert or ignore into matter_sources(native,account,recipient,origin)
          select source,?,?,mine from messages where source=? and chat=? and sender=?`)
          .run(active, recipient, line.id, chat.id, line.sender.key);
      })();
      return forward(line.id, active, now);
    },
    recover(active: string, now: number) {
      const missed = db.query("select native from matter_sources where account=? and forwarded=0 order by rowid").all(active) as { native: string }[];
      for (const row of missed) forward(row.native, active, now);
    },
    pending(chat: number) {
      return !!db.query(`select 1 from messages m join matter_sources a on m.source=a.native
        where m.chat=? and m.given=0 and a.forwarded=0 limit 1`).get(chat);
    },
    refs(rows: Stored[]): Evidence[] {
      const active = account();
      if (!active) return [];
      return rows.flatMap(r => read(r.source, active)?.forwarded
        ? [{ source, accountKey: active, nativeId: r.source, revision: "1", kind: "chat" }] : []);
    },
    text(plugin: string, who: string, native: string) {
      if (plugin === source && account() === who) return read(native, who)?.body;
    },
  };
}
