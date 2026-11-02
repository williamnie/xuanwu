/**
 * TD-6 3.4 / 第 6 节：联系我短号。短号循环使用 1~999，7 天有效；分配时跳过仍有效的号。
 * `action_id` 存待决事项引用：`proposal:<提案 id>` 或 `pi_action:<动作 id>`。
 */
import type { RunnerDatabase } from "../../db/database.ts";

export const CONTACT_REF_TTL_MS = 7 * 24 * 60 * 60_000;
export const CONTACT_REF_MAX = 999;

export type ContactRef = { short_no: number; action_id: string; created_at: string; expires_at: string };
export type ContactRefLookup =
  | { status: "valid"; ref: ContactRef }
  | { status: "expired"; ref: ContactRef }
  | { status: "unknown" };

export class ContactRefsExhaustedError extends Error {}

/** 同一事项已有有效短号时复用；否则分配新号。 */
export function assignContactRef(db: RunnerDatabase, actionRef: string, now = new Date()): ContactRef {
  return db.transaction(() => {
    const existing = findValidContactRef(db, actionRef, now);
    if (existing) return existing;
    const valid = new Set(db.sqlite.query<{ short_no: number }, [string]>(
      "select short_no from pi_contact_refs where julianday(expires_at) > julianday(?)"
    ).all(now.toISOString()).map((row) => row.short_no));
    const last = db.sqlite.query<{ short_no: number }, []>(
      "select short_no from pi_contact_refs order by created_at desc, rowid desc limit 1"
    ).get()?.short_no ?? 0;
    let shortNo = 0;
    for (let step = 1; step <= CONTACT_REF_MAX; step++) {
      const candidate = ((last - 1 + step) % CONTACT_REF_MAX) + 1;
      if (!valid.has(candidate)) { shortNo = candidate; break; }
    }
    if (shortNo === 0) throw new ContactRefsExhaustedError("all contact short numbers are in use");
    const ref: ContactRef = {
      short_no: shortNo,
      action_id: actionRef,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + CONTACT_REF_TTL_MS).toISOString()
    };
    db.sqlite.run(
      "insert or replace into pi_contact_refs (short_no, action_id, created_at, expires_at) values (?, ?, ?, ?)",
      [ref.short_no, ref.action_id, ref.created_at, ref.expires_at]
    );
    return ref;
  }).immediate();
}

export function findValidContactRef(db: RunnerDatabase, actionRef: string, now = new Date()): ContactRef | null {
  return db.sqlite.query<ContactRef, [string, string]>(
    `select short_no, action_id, created_at, expires_at from pi_contact_refs
     where action_id=? and julianday(expires_at) > julianday(?) order by created_at desc limit 1`
  ).get(actionRef, now.toISOString()) ?? null;
}

export function lookupContactRef(db: RunnerDatabase, shortNo: number, now = new Date()): ContactRefLookup {
  const ref = db.sqlite.query<ContactRef, [number]>(
    "select short_no, action_id, created_at, expires_at from pi_contact_refs where short_no=?"
  ).get(shortNo);
  if (!ref) return { status: "unknown" };
  return Date.parse(ref.expires_at) > now.getTime() ? { status: "valid", ref } : { status: "expired", ref };
}
