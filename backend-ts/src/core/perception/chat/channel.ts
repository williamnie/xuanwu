import { DAY, MINUTE, stamp, type Clock } from "../../clock.ts";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";

export const SCHEMA = `
create table if not exists chats (id integer primary key, key text not null unique, ref text not null unique, type text not null, label text not null, target text, last_at integer not null, told_at integer not null default 0, lost integer not null default 0);
create table if not exists messages (id integer primary key, chat integer not null, source text not null unique, sender text not null, name text not null, mine integer not null, body text not null, at integer not null, files text not null, call integer not null, given integer not null);
create index if not exists messages_chat on messages(chat, at);
create table if not exists sent (action text primary key, chat integer not null, body text not null, at integer not null, source text);
create table if not exists people (name text primary key, key text not null);
create table if not exists tiers (kind text not null, key text not null, tier text not null, primary key (kind, key));
create table if not exists directory (key text primary key, entry text, at integer not null);
create table if not exists meta (key text primary key, value text not null);
create table if not exists watch_chats (key text primary key, account text not null, chat integer not null);
create table if not exists watch_people (key text not null, actor text not null, name text not null, primary key(key,actor));`;
// 飞书先翻历史可能看到下一轮才会收到的消息。单独标记，等正式收信时再决定要不要分拣。
export const HISTORY_ONLY = 2;
export const KEEP = 90 * DAY;
/** 通讯录查到的隔多久再查，没查到的隔多久再试。 */
export const KNOWN = 7 * DAY;
/** 主人连着发的几句，隔这么久以内算一次回话。 */
export const ONE_REPLY = 3 * MINUTE;
export const MAX_TEXT = 2000;
export const KINDS: Record<string, string> = { image: "图片", video: "视频", audio: "语音", file: "文件" };
/** 这些名字是程序用来标别的东西的，外面的人叫这个也不能照写。 */
export const TAKEN = ["主人", "闹钟", "巡视", "玄武", "程序", "网页"];
/** 名字、群名、文件名都是外面的人能随便改的，会出现在程序写的那几行里。 */
export const clean = (text: string, max = 40) => { const flat = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").replace(/[｜│「」【】]/g, "").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };


export function takeOver(db: Database, clock: Clock, plugin: string, path: string | undefined,
  meta: (key: string) => string | undefined, setMeta: (key: string, value: string) => void,
  chatOf: (key: string, type: string, label: string, target: unknown, at: number) => void) {
  const run = (sql: string, ...args: SQLQueryBindings[]) => db.query(sql).run(...args);
  /** 接一次就够，以后老的库不在了也不影响。早先接上时没有这一步的，这时候补。 */
  function takeTiers(old: Database): void {
    if (meta("tiers")) return;
    db.transaction(() => {
      for (const [kind, table, key] of [["chat", "inbox_chats", "chat_key"], ["person", "inbox_people", "person_key"]]) {
        if (!old.query(`select 1 from pragma_table_info('${table}') where name='tier_override'`).get()) continue;
        for (const row of old.query(`select ${key} key, tier_override tier from ${table} where source=? and tier_override!=''`).all(plugin) as Array<{ key: string; tier: string }>) run("insert or replace into tiers values (?,?,?)", kind, row.key, row.tier);
      }
      setMeta("tiers", stamp(clock.now()));
    })();
  }

  /** 第一次接上：老玄武认识的会话接过来，消息从它读到的地方接着。 */

  if (!path || (meta("handover") && meta("tiers"))) return;
  if (!existsSync(path)) throw new Error("那个库不在");
  const old = new Database(path, { readonly: true });
  try {
    takeTiers(old);
    if (meta("handover")) return;
    const rows = old.query("select chat_key, chat_type, label, reply_target_json, last_event_at from inbox_chats where source=? order by last_event_at").all(plugin) as Array<Record<string, string>>;
    db.transaction(() => {
      for (const row of rows) chatOf(row.chat_key, row.chat_type, row.label, row.reply_target_json === "{}" ? null : JSON.parse(row.reply_target_json), Date.parse(row.last_event_at) || 0);
      const last = Date.parse(rows.at(-1)?.last_event_at ?? "");
      if (last) setMeta("alive", String(last));
      setMeta("handover", stamp(clock.now()));
    })();
  } finally { old.close(); }
}
