import type { Store } from "../db.ts";
import { createHash } from "node:crypto";

// 不把删除的原话写进索引。屏蔽编号跨重启保留，短期隔离到期后，重建前情也不会重新取回原文。
export function createWithdrawalStore(db: Store) {
  db.sqlite.run(`
    create table if not exists hidden_history (
      kind text not null, entry integer not null, primary key(kind,entry));
    create table if not exists history_reads (
      reader integer not null, source_id integer not null, primary key(reader,source_id));
    create table if not exists history_memory (
      memory_id integer not null, reader integer not null, primary key(memory_id,reader));
    create table if not exists forgotten_memory (fingerprint blob primary key);
    create table if not exists visibility_revision (id integer primary key, rev integer not null);
    insert or ignore into visibility_revision values(1,0);
    create index if not exists visibility_turn on journal(turn) where kind='turn';
    create index if not exists visibility_memory on memory(kind,at) where kind='gone';
    create index if not exists visibility_basis on memory_basis(inbox_id);
  `);
  for (const row of db.all("select id,text from memory where kind='gone'"))
    if (!blockedMemory(db, row.text)) maskMemory(db, row.id, row.text);
}

const fingerprint = (text: string) => createHash("sha256").update(text.normalize("NFKC").replace(/\s+/gu, "")).digest();
export const blockedMemory = (db: Store, text: string) =>
  !!db.get("select 1 from forgotten_memory where fingerprint=?", fingerprint(text));
export const visibilityRevision = (db: Store) => Number(db.get("select rev from visibility_revision where id=1")?.rev ?? 0);
export const changedVisibility = (db: Store) => db.run("update visibility_revision set rev=rev+1 where id=1");
export const masked = (db: Store, kind: string, id: number) =>
  !!db.get("select 1 from hidden_history where kind=? and entry=?", kind, id);

export function maskMemory(db: Store, id: number, text: string) {
  if (!text.trim()) return;
  db.run("insert or ignore into forgotten_memory values(?)", fingerprint(text));
  // 只在主人删除时找一遍原信、复述和提炼它的回合。即使模型改写过原话，也能按来源找回去。
  db.run(`insert or ignore into hidden_history select 'inbox',id from inbox
    where instr(body,?) or instr(note,?) or id in (select inbox_id from memory_basis where memory_id=?)`, text, text, id);
  db.run("insert or ignore into hidden_history select 'inbox',reader from history_memory where memory_id=?", id);
  db.run(`insert or ignore into hidden_history select 'conversation',id from conversation
    where instr(text,?) or instr(files,?)`, text, text);
  db.run(`insert or ignore into hidden_history select 'todos',id from todos
    where instr(title,?) or instr(want,?) or instr(known,?) or instr(words,?) or instr(next_text,?)`, text,text,text,text,text);
  db.run(`insert or ignore into hidden_history select 'memory',id from memory
    where kind in ('owner','fact') and instr(text,?)`, text);
  changedVisibility(db);
}
