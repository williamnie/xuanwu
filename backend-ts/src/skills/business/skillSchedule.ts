/**
 * v0.4.0 M2.5：技能的定时触发。actions.json 的 trigger.schedule 写明主人时区的 HH:MM、星期几和固定参数，
 * 采纳时一并授权（摘要覆盖整个清单）。调度器每轮看一次：到点后 2 小时内补跑，过了就跳过（停机很久不补旧的）。
 * 同一技能同一天同一时刻只跑一次（幂等键带本地日期）。结果写进动作记录和动态，失败照常记为待你处理。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { readUserTimeZone } from "../../pi/contact/userSchedule.ts";
import { SKILL_SCHEDULE_DAYS } from "./skillActions.ts";
import { authorizedBusinessSkills } from "./skillGrants.ts";
import { runAdoptedSkill } from "./skillOwnerRun.ts";

const CATCH_UP_MS = 2 * 3_600_000;

type LocalNow = { date: string; minutes: number; day: string };

export function localNow(now: Date, timeZone: string): LocalNow {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short"
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), day: String(parts.weekday).slice(0, 3).toLowerCase() };
}

export type ScheduledSkillRun = { skill_id: string; at: string; status: string };

export async function runDueSkillSchedules(db: RunnerDatabase, now = new Date()): Promise<ScheduledSkillRun[]> {
  const local = localNow(now, readUserTimeZone(db).time_zone);
  const ran: ScheduledSkillRun[] = [];
  for (const found of authorizedBusinessSkills(db)) {
    for (const slot of found.actions.trigger.schedule ?? []) {
      if (slot.days.length && !slot.days.includes(local.day)) continue;
      const [hour, minute] = slot.at.split(":").map(Number);
      const late = (local.minutes - (hour! * 60 + minute!)) * 60_000;
      if (late < 0 || late > CATCH_UP_MS) continue;
      try {
        const result = await runAdoptedSkill(db, { source: "skill_schedule" }, found, slot.params, {
          trigger: "schedule", evidence: `skill_schedule:${found.skill.id}:${local.date}T${slot.at}`,
          idempotencyKey: `skill-schedule:${found.skill.key}:${local.date}:${slot.at}`
        }) as { status?: string };
        ran.push({ skill_id: found.skill.id, at: slot.at, status: String(result?.status ?? "") });
      } catch (error) {
        console.error(JSON.stringify({ event: "skill_schedule_failed", skill_id: found.skill.id, at: slot.at, error: error instanceof Error ? error.message : String(error) }));
        ran.push({ skill_id: found.skill.id, at: slot.at, status: "failed" });
      }
    }
  }
  return ran;
}

let inFlight: Promise<ScheduledSkillRun[]> | null = null;

/** 调度器调用：命令可能跑很久，后台单飞执行，不挡调度器其余阶段。 */
export function startDueSkillSchedules(db: RunnerDatabase, now = new Date()): { status: "started" | "busy" } {
  if (inFlight) return { status: "busy" };
  inFlight = runDueSkillSchedules(db, now).finally(() => { inFlight = null; });
  return { status: "started" };
}
