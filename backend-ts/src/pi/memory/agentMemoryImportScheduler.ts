import type { RunnerDatabase } from "../../db/database.ts";
import type { NodeHub } from "../../nodes/hub.ts";
import { localDateKey, readUserSchedule, todayAt } from "../contact/userSchedule.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { scanMemoryImportMachines } from "./memoryImportMachines.ts";
import { tryImportAgentMemory } from "./agentMemoryImport.ts";
import { assignImportedProjects, syncImportedSources } from "./agentMemoryCleanup.ts";
import { bt } from "../../i18n/text.ts";

const LAST_DATE_KEY = "pi.agent_memory_import.last_date";
type Context = { database: RunnerDatabase; nodeHub?: NodeHub; localSkillHomeDir?: string };

/** 先持久化领取日期：并发周期、重启及失败均不在当天重跑。失败留账，下一晚重扫。 */
export async function runAgentMemoryImportOnce(context: Context, options: { now?: Date } = {}) {
  const db = context.database;
  const now = options.now ?? new Date();
  const timezone = readUserSchedule(db).timezone;
  const date = localDateKey(now, timezone);
  const result = { status: "skipped" as "skipped" | "completed" | "failed", machines: 0, imported: 0, failed: 0, assigned: 0, gone: 0, restored: 0 };
  if (now < todayAt(now, timezone, "23:00")) return result;
  const claimed = db.transaction(() => {
    const last = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(LAST_DATE_KEY);
    if (last && last.value >= date) return false;
    db.sqlite.run(`insert into app_preferences (key,value,updated_at) values (?,?,?)
      on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at`, [LAST_DATE_KEY, date, now.toISOString()]);
    return true;
  }).immediate();
  if (!claimed) return result;
  try {
    const scanStartedAt = new Date();
    const scan = await scanMemoryImportMachines({ ...context, onlineOnly: true });
    result.machines = scan.machines.length;
    const failed = new Set(scan.machines.filter(m => m.errors.length || m.truncated).map(m => m.machine));
    const scanned = new Set(scan.machines.map(m => m.machine));
    for (const candidate of scan.candidates) {
      if (!scanned.has(candidate.machine) || failed.has(candidate.machine)) continue;
      try { if (tryImportAgentMemory(db, candidate.id, now)) result.imported++; }
      catch { failed.add(candidate.machine); }
    }
    result.assigned = assignImportedProjects(db, now);
    Object.assign(result, syncImportedSources(db, [...scanned].filter(machine => !failed.has(machine)), scanStartedAt));
    result.failed = failed.size;
    result.status = result.failed ? "failed" : "completed";
  } catch {
    result.status = "failed";
    result.failed = Math.max(1, result.failed);
  }
  db.sqlite.run(`insert into app_preferences (key,value,updated_at) values (?,?,?)
    on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at`,
    ["pi.agent_memory_import.finished_date", date, now.toISOString()]);
  recordBrainEvent(db, { origin: "memory", kind: "agent_memory_import", now,
    title: bt("b.pi.memory.agentMemoryImportScheduler.1", { machines: result.machines, imported: result.imported, failed: result.failed }),
    detail: { date, timezone, ...result } });
  return result;
}
