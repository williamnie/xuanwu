import { recipientOf, revisionOf, segments } from "./evidence.ts";
import type { Database } from "bun:sqlite";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Host } from "../../package.ts";
import { MATTER_VERSION, type ChatFact, type Evidence } from "../../matters/contracts.ts";

type Channel = { id: number; key: string; type: string };
type Stored = { sender: string; name: string; body: string; chat: number; mine: number; source: string; at: number };
type Found = Stored & { call: number; type: string; revision: string; unavailable: ChatFact["unavailable"]; reply: string | null; indirect: number; chat_key: string; recipient: string | null; forwarded: number; origin: number | null };

/** 主库只收引用。插件负责原件和首次接收时的账号、发件方向、收件人，重放不从后来的聊天猜。 */
export function chatRelay(db: Database, source: string, account: () => string | undefined,
  allowed: (channel: number, sender: string, name: string) => boolean) {
  db.run("create table if not exists matter_sources (native text primary key,account text not null,forwarded integer not null default 0)");
  for (const [field, type] of [["recipient", "text"], ["origin", "integer"], ["revision", "text not null default '1'"],
    ["unavailable", "text"], ["reply", "text"], ["open_id", "text"], ["indirect", "integer not null default 1"]]) {
    if (!db.query("select 1 from pragma_table_info('matter_sources') where name=?").get(field))
      db.run(`alter table matter_sources add column ${field} ${type}`);
  }
  let observe: Host["chatEvent"], report: Host["chatCoverage"], pendingFrom: Host["chatPendingFrom"];
  function read(native: string, active: string) {
    const row = db.query(`select m.*,c.key chat_key,c.type,a.recipient,a.forwarded,a.origin,a.revision,a.unavailable,a.reply,a.indirect from matter_sources a join messages m on m.source=a.native
      join chats c on c.id=m.chat where a.native=? and a.account=?`).get(native, active) as Found | null;
    if (!row || row.origin != null && row.origin !== row.mine || !allowed(row.chat, row.sender, row.name)) return;
    return row;
  }
  function forward(native: string, active: string, now: number) {
    if (!observe || active !== account()) return;
    const row = read(native, active);
    if (!row || row.forwarded) return;
    const fact: ChatFact = {
      v: MATTER_VERSION, source, accountKey: active, kind: "chat", chatKey: row.chat_key, nativeId: native, revision: row.revision,
      origin: row.mine === 2 ? "delegated" : row.mine ? "owner" : "other", actorKey: row.sender,
      recipientKey: row.mine ? row.recipient : active,
      occurredAt: row.at, receivedAt: now, direction: row.mine ? "outgoing" : "incoming",
      ref: source + ":" + native, text: row.unavailable ? "" : row.body,
      ...(row.unavailable ? { unavailable: row.unavailable } : { segments: segments(row.body) }),
      ...(row.reply ? { replyTo: JSON.parse(row.reply) } : {}),
    };
    let fast;
    try { fast = observe(fact); }
    catch { return; } // 主库未确认；本地待转发标记和未送的原消息保留。
    db.query("update matter_sources set forwarded=1 where native=? and account=?").run(native, active);
    return fast;
  }
  return {
    connect(host: Host) { observe = host.chatEvent; report = host.chatCoverage; pendingFrom = host.chatPendingFrom; },
    disconnect() { observe = undefined; report = undefined; pendingFrom = undefined; },
    from(account: string | undefined, fallback: number) {
      return Math.min(fallback, account && pendingFrom?.(account) || fallback);
    },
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
      const covered = (id: number, through: number) => {
        const chat = keys.get(id);
        if (!chat || !active || !update || account() !== active || report !== update) return;
        if (db.query(`select 1 from matter_sources a join messages m on m.source=a.native
          where a.account=? and m.chat=? and a.forwarded=0 limit 1`).get(active, id)) return false;
        const ok = update({ account: active, chat, generation, from, through });
        if (ok) keys.delete(id);
        return ok;
      };
      return { covered, pending: (id: number) => keys.has(id), close(through: number) {
        for (const id of keys.keys()) covered(id, through);
        return !keys.size;
      } };
    },
    priorAccounts: () => (db.query("select distinct account from matter_sources limit 2").all() as { account: string }[]).map(r => r.account),
    newer(line: SourceEventLine, id: number): boolean {
      const active = account(), row = active && read(line.id, active);
      if (!row || row.chat !== id || row.sender !== line.sender.key || !!row.mine !== line.is_self || row.unavailable) return false;
      if (line.hints.unavailable === "deleted") return true;
      const rev = revisionOf(line);
      return /^\d+$/.test(row.revision) && /^\d+$/.test(rev) && BigInt(rev) > BigInt(row.revision);
    },
    record(line: SourceEventLine, chat: Channel, now: number, write: () => void) {
      const active = account();
      if (!active || !line.id?.trim() || !line.sender.key?.trim() || line.sender.key.startsWith("name:")
        || line.truncated || line.hints.truncated || line.hints.event_id_only || line.hints.sender_type && line.hints.sender_type !== "user" || !allowed(chat.id, line.sender.key, line.sender.name)) return write();
      db.transaction(() => {
        write();
        const peers = line.is_self && chat.type === "direct" ? db.query(`select distinct sender from messages m join matter_sources a
          on a.native=m.source where m.chat=? and m.mine=0 and a.account=? limit 2`).all(chat.id, active) as {sender: string}[] : [];
        const hints = line.hints;
        const open = typeof hints.quoted_open_id === "string" ? hints.quoted_open_id : null;
        const parent = typeof hints.quoted_message_id === "string" ? hints.quoted_message_id : open
          ? (db.query("select native from matter_sources where account=? and open_id=?").get(active,open) as { native: string } | null)?.native : null;
        const quoted = parent ? read(parent, active) : undefined;
        const same = quoted?.chat === chat.id && !quoted.unavailable && quoted.forwarded ? quoted : undefined;
        const reply: Evidence | null = same ? { source, accountKey: active, kind: "chat", nativeId: same.source, revision: same.revision } : null;
        const recipient = recipientOf(line, peers.map(p => p.sender), same?.mine === 0 ? same.sender : undefined);
        // 引用关系照常保留。是否明确另有所指要同时留存，重放时不能只看被引用者。
        const indirect = hints.at_all === true || (Array.isArray(hints.mention_keys) && hints.mention_keys.length > 0 && hints.mentions_self !== true);
        const rev = revisionOf(line);
        const unavailable = hints.unavailable === "deleted" ? "deleted" : null;
        db.query(`insert into matter_sources(native,account,recipient,origin,revision,unavailable,reply,open_id,indirect)
          select source,?,?,mine,?,?,?,?,? from messages where source=? and chat=? and sender=?
          on conflict(native) do update set revision=excluded.revision,unavailable=excluded.unavailable,
            forwarded=0,reply=excluded.reply,recipient=excluded.recipient,indirect=excluded.indirect
          where account=excluded.account and unavailable is null and (revision<>excluded.revision or excluded.unavailable is not null)`)
          .run(active, recipient, rev, unavailable, reply ? JSON.stringify(reply) : null, typeof hints.open_id === "string" ? hints.open_id : null, Number(indirect),
            line.id, chat.id, line.sender.key);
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
      return rows.flatMap(r => {
        const row = read(r.source, active);
        return row?.forwarded && !row.unavailable
          ? [{ source, accountKey: active, nativeId: r.source, revision: row.revision, kind: "chat" }] : [];
      });
    },
    /** 引用原件可能在排队期被撤回、修订或失权。此时不能借引用把本人的话并入他人的来信。 */
    targeted(native: string) {
      const active = account();
      if (!active) return;
      const row = read(native,active);
      if (!row?.forwarded || row.mine!==1 || row.unavailable || !row.recipient) return;
      if (!row.reply) return {recipient:row.recipient};
      let ref: Evidence;
      try { ref=JSON.parse(row.reply); } catch { return; }
      if (ref?.kind!=="chat" || ref.source!==source || ref.accountKey!==active) return;
      const parent=read(ref.nativeId,active);
      if (!parent?.forwarded || parent.unavailable || parent.revision!==ref.revision || parent.chat!==row.chat ||
          parent.at>row.at || parent.mine!==0 || parent.sender!==row.recipient) return;
      return {recipient:row.recipient,quote:ref.nativeId};
    },
    audience(plugin: string, who: string, native: string) {
      if (plugin !== source || account() !== who) return;
      const row = read(native, who);
      if (!row || row.unavailable) return;
      if (row.type === "direct") return "direct" as const;
      // call=2 表示主人要求该群参加分拣。只有定向点名或回复主人的有效原件才能作为直接委托。
      if (row.call === 1) return "addressed" as const;
      if (row.reply && !row.mine && !row.indirect) {
        let reply: Evidence;
        try { reply = JSON.parse(row.reply) as Evidence; } catch { return "group" as const; }
        const parent = reply?.kind === "chat" && reply.source === plugin && reply.accountKey === who
          ? read(reply.nativeId, who) : undefined;
        if (parent?.chat === row.chat && parent.mine === 1 && parent.forwarded && !parent.unavailable &&
            parent.revision === reply.revision && parent.at <= row.at) return "addressed" as const;
      }
      return "group" as const;
    },
    text(plugin: string, who: string, native: string) {
      if (plugin !== source || account() !== who) return;
      const row = read(native, who);
      if (row && !row.unavailable) return row.body;
    },
  };
}
