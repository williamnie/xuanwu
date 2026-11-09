import type { PiGuardianAlert } from "../db/repositories/pi/guardianAlerts.ts";

export const PROCESS_GROUP_MEMORY_ALERT_TYPE = "runner_process_group_memory_budget";

export function guardianIncidentFirstSeenAt(alert: PiGuardianAlert): string {
  if (alert.alert_type !== PROCESS_GROUP_MEMORY_ALERT_TYPE) return alert.created_at;
  try {
    const evidence = JSON.parse(alert.evidence_json);
    // 旧版只保留最近一次越界采样，用该时间避免把历史记录的年龄算入本次事故。
    const start = evidence?.incident_started_at ?? evidence?.sample?.sampled_at;
    if (typeof start === "string" && Number.isFinite(Date.parse(start))) return start;
  } catch {
    // 旧版非结构化记录仍可用行创建时间展示。
  }
  return alert.created_at;
}
