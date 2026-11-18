/**
 * ADR-XW-0101：按技能办（skill.run）接入 TD-3 放权规则的两处差异。
 * - 类别动作类型按技能分开：skill.run:<技能名>；
 * - 技能自己的限制（只在值守时间自动、每天自动上限）只会让判定更严。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { ActionProposalAction } from "../../db/repositories/pi/actionProposalValidation.ts";
import { cleanString } from "../../util/values.ts";
import { zonedDayStart } from "./inboxAutonomySettings.ts";

export const SKILL_RUN_COMPLETED_EVENT = "skill_runtime.completed";

/** 放权判定用的类别动作类型：skill.run 按技能分开，其余就是动作类型本身。 */
export function inboxAutonomyActionType(action: Pick<ActionProposalAction, "type" | "payload">): string {
  const skillId = cleanString(action.payload?.skill_id);
  return action.type === "skill.run" && skillId ? `skill.run:${skillId}` : action.type;
}

/** 技能自己的限制只会让判定更严：只在值守时间自动、每天自动执行的次数上限。payload 由分拣引擎构造。 */
export function skillRunLimits(db: RunnerDatabase, action: ActionProposalAction, timeZone: string, now: Date): { offDutyOnly: boolean; capReached: boolean } {
  if (action.type !== "skill.run") return { offDutyOnly: false, capReached: false };
  const cap = Number(action.payload.daily_cap);
  const skillId = cleanString(action.payload.skill_id);
  const capReached = Number.isInteger(cap) && cap > 0 && skillRunsToday(db, skillId, zonedDayStart(now, timeZone)) >= cap;
  return { offDutyOnly: action.payload.on_duty_only === true, capReached };
}

/** 今天（用户时区）这个技能成功执行了几次。 */
export function skillRunsToday(db: RunnerDatabase, skillId: string, dayStart: Date): number {
  return db.sqlite.query<{ n: number }, [string, string, string]>(
    `select count(*) as n from pi_action_events where event_type=? and created_at>=? and json_valid(payload_json)
       and json_extract(payload_json,'$.skill_id')=? and json_extract(payload_json,'$.status')='succeeded'`
  ).get(SKILL_RUN_COMPLETED_EVENT, dayStart.toISOString(), skillId)?.n ?? 0;
}
