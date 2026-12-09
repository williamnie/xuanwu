import type { RunnerDatabase } from "../db/database.ts";
import { todayAt } from "../pi/contact/userSchedule.ts";
import type { AppCard } from "./appContract.ts";

export type AppPushPriority = "silent" | "ordinary" | "interrupt";
const MAX_ORDINARY_PUSHES = 6;
const RESERVED = "POLICY_ORDINARY_RESERVED";
const POLICY_DEVICE = "";

export function appCardPushPriority(card: AppCard, urgent = false): AppPushPriority {
  if (card.intent === "reply" || card.intent === "todo") return urgent ? "ordinary" : "silent";
  if (card.intent === "own_session_link"
    || card.id.startsWith("proposal:inbox-completion-reply") || card.id.startsWith("own-session-link:")) return "silent";
  if (card.kind !== "decide") return "silent";
  if (["run", "work", "agent_session"].includes(card.subject_ref.type) || (card.risk === "high" && card.intent === "action")) return "interrupt";
  return "ordinary";
}

export function auditPushSuppression(db: RunnerDatabase, id: string, reason: "SILENT" | "DAILY_BUDGET", now: Date, since: string): void {
  const status = `SUPPRESSED_${reason}`;
  db.sqlite.run(`
    insert into app_push_audit(card_id,device_id,result,created_at)
    select ?,?,?,? where not exists (
      select 1 from app_push_audit where card_id=? and result=? and created_at>=?
    )
  `, [id, POLICY_DEVICE, status, now.toISOString(), id, status, since]);
}

/** One reservation covers a grouped notification to all devices, including concurrent flushes or retries. */
export function reserveOrdinaryPush(db: RunnerDatabase, groupId: string, now: Date, timezone: string): boolean {
  const since = todayAt(now, timezone, "00:00").toISOString();
  return db.transaction(() => {
    const row = db.sqlite.query<{ count: number; reserved: number | null }, [string, string, string]>(`
      select count(*) count, max(card_id = ?) reserved from app_push_audit where result=? and created_at>=?
    `).get(groupId, RESERVED, since)!;
    if (row.reserved) return true;
    if (row.count >= MAX_ORDINARY_PUSHES) return false;
    db.sqlite.run("insert into app_push_audit(card_id,device_id,result,created_at) values(?,?,?,?)",
      [groupId, POLICY_DEVICE, RESERVED, now.toISOString()]);
    return true;
  }).immediate();
}
