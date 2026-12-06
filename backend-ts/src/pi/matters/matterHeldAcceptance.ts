/**
 * v0.4.0 M2.8：验收只取证，结论交大脑（大纲 §5）。
 *
 * 验收判「通过」后，issue 不再直接标完成，而是停在 in_progress 等大脑的结论（runner/brainAcceptance.ts 记一条 held 事件）。
 * 这里只做数据库层的判断，给 Matter 工具和主 Pi 回合用：
 * - 哪些 issue 正在等大脑的结论；
 * - 大脑这次说的是「没达到，原执行者接着改」（matter_redispatch 在有等结论的 issue 时写 redispatched + mode=same_issue）。
 */
import type { RunnerDatabase } from "../../db/database.ts";

export const PI_ACCEPTANCE_HELD_EVENT = "issue.pi_acceptance_held_for_brain.v1";
/** 落结论失败（比如 issue 期间变了）时放开等待，重新请验收取证。 */
export const PI_ACCEPTANCE_HOLD_RELEASED_EVENT = "issue.pi_acceptance_hold_released.v1";
const APPLIED_EVENT = "issue.pi_acceptance_applied.v1";

/** issue 正停在验收通过、等大脑结论：最近一条 held 事件之后没有任何 applied 事件，且 issue 还是 in_progress。 */
export function isAcceptanceHeld(db: RunnerDatabase, issueId: number): boolean {
  const issue = db.sqlite.query<{ status: string }, [number]>("select status from issues where id = ?").get(issueId);
  if (issue?.status !== "in_progress") return false;
  const held = db.sqlite.query<{ id: number }, [number, string]>(
    "select id from issue_events where issue_id = ? and type = ? order by id desc limit 1").get(issueId, PI_ACCEPTANCE_HELD_EVENT);
  if (!held) return false;
  return !db.sqlite.query("select 1 from issue_events where issue_id = ? and type in (?, ?) and id > ? limit 1")
    .get(issueId, APPLIED_EVENT, PI_ACCEPTANCE_HOLD_RELEASED_EVENT, held.id);
}

/** 这件事里正在等大脑结论的 issue（执行类挂靠）。 */
export function heldIssuesOfMatter(db: RunnerDatabase, matterId: number): number[] {
  return db.sqlite.query<{ entity_id: string }, [number]>(
    "select entity_id from matter_links where matter_id = ? and entity_type = 'issue'").all(matterId)
    .map((row) => Number(row.entity_id)).filter((id) => Number.isSafeInteger(id) && isAcceptanceHeld(db, id));
}

/** 所有正在等大脑结论的 issue。 */
export function allHeldIssues(db: RunnerDatabase): number[] {
  return db.sqlite.query<{ issue_id: number }, [string]>(
    "select distinct e.issue_id from issue_events e join issues i on i.id = e.issue_id where e.type = ? and i.status = 'in_progress'"
  ).all(PI_ACCEPTANCE_HELD_EVENT).map((row) => row.issue_id).filter((id) => isAcceptanceHeld(db, id));
}

/** 大脑对这个 issue 的验收结论还没给（issue_accepted 待决事件未处理）。 */
export function brainVerdictPending(db: RunnerDatabase, issueId: number): boolean {
  return Boolean(db.sqlite.query(
    "select 1 from matter_events where kind = 'issue_accepted' and decision_outcome = 'pending' and json_extract(payload_json, '$.issue_id') = ? limit 1"
  ).get(issueId));
}

/** 大脑说没达到、要原执行者接着改：返回它给的要求；没有则 null。只认这次 issue_accepted（等结论）之后写的。 */
export function brainReworkInstruction(db: RunnerDatabase, issueId: number): string | null {
  const accepted = db.sqlite.query<{ id: number }, [number]>(
    "select id from matter_events where kind = 'issue_accepted' and json_extract(payload_json, '$.issue_id') = ? order by id desc limit 1").get(issueId);
  if (!accepted) return null;
  const row = db.sqlite.query<{ payload_json: string }, [number, number]>(
    `select payload_json from matter_events where kind = 'redispatched' and json_extract(payload_json, '$.mode') = 'same_issue'
     and json_extract(payload_json, '$.issue_id') = ? and id > ? order by id desc limit 1`).get(issueId, accepted.id);
  if (!row) return null;
  try { return String((JSON.parse(row.payload_json) as { instruction?: unknown }).instruction ?? "").trim() || null; } catch { return null; }
}

/** 正在等大脑结论的那张验收卡的指纹；没在等则 null。 */
export function heldFingerprint(db: RunnerDatabase, issueId: number): string | null {
  if (!isAcceptanceHeld(db, issueId)) return null;
  const row = db.sqlite.query<{ payload: string }, [number, string]>(
    "select payload from issue_events where issue_id = ? and type = ? order by id desc limit 1").get(issueId, PI_ACCEPTANCE_HELD_EVENT);
  try { return String((JSON.parse(row?.payload ?? "{}") as { card_fingerprint?: unknown }).card_fingerprint ?? "") || null; } catch { return null; }
}
