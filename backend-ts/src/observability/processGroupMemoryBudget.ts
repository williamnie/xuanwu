import { type ObservedProcess, PROCESS_GROUP_MEMORY_BUDGETS, type ProcessMemoryPhase, type ProcessGroupMemoryOptions, type FootprintMeasurementSource, PROCESS_GROUP_MEMORY_FRESHNESS_MS, type FootprintState, type ProcessMemoryBudgetAlert, type ProcessMemoryBudgetRecovery, guardianIncidentFirstSeenAt, PROCESS_GROUP_MEMORY_ALERT_TYPE, highestMemorySeverity, severityRank } from "./processGroupMemory.ts";
import { collectDarwinPhysicalFootprints } from "./darwinProcessMemory.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { ProcessTreeEntry } from "../providers/codex/processLifecycle.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { listPiGuardianAlerts, resolvePiGuardianAlert, updatePiGuardianAlert, upsertPiGuardianAlert } from "../db/repositories/pi/guardianAlerts.ts";

export function inspectMemoryProcessTable(): ProcessTreeEntry[] {
  const result = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,pgid=,rss=,lstart=,command="], { stderr: "ignore", stdout: "pipe" });
  if (result.exitCode !== 0) return [];
  return new TextDecoder().decode(result.stdout).split("\n").map(parseMemoryProcessRow).filter(isProcessRow);
}

export async function collectMacOSFootprint(pids: number[]): Promise<Map<number, number>> {
  return await collectDarwinPhysicalFootprints(pids);
}

export function parseMemoryProcessRow(line: string): ProcessTreeEntry | undefined {
  const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/);
  if (!match) return;
  return {
    command: `${match[5]}\t${match[6]}`,
    pgid: Number(match[3]), pid: Number(match[1]), ppid: Number(match[2]), rss_bytes: Number(match[4]) * 1024
  };
}

export function processStartedAt(row: ProcessTreeEntry): string {
  if (!row.command.includes("\t")) return "unknown";
  const [value] = row.command.split("\t", 1);
  return value?.trim() && value !== "unknown" ? value : "unknown";
}

export function rawCommand(command: string): string { return command.includes("\t") ? command.slice(command.indexOf("\t") + 1) : command; }

export function descendantTree(rows: ProcessTreeEntry[], rootPID: number): ProcessTreeEntry[] {
  const root = rows.find((row) => row.pid === rootPID);
  if (!root) return [];
  const selected = new Map<number, ProcessTreeEntry>([[root.pid, root]]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (selected.has(row.pid) || !selected.has(row.ppid)) continue;
      selected.set(row.pid, row);
      changed = true;
    }
  }
  return [...selected.values()];
}

export function processRole(command: string, providerOwned: boolean): string {
  const value = rawCommand(command).toLowerCase();
  if (value.includes("xuanwu-agentic")) return "agentic-worker";
  if (value.includes("__usage-index-worker")) return "usage-index";
  if (value.includes("app-server")) return "codex-app-server";
  if (value.includes("code-mode-host")) return "tool-host";
  if (value.includes("mcp") || value.includes("plugin-appserver")) return "mcp";
  return providerOwned ? "provider-child" : "runner-child";
}

export function genericOwner(command: string): string {
  const value = rawCommand(command);
  if (value.includes("xuanwu-agentic")) return "runner:agentic";
  return value.includes("__usage-index-worker") ? "runner:usage-index" : "runner:child";
}

export function safeOwner(owners: string[]): string {
  if (owners.length === 0) return "provider:idle-ttl";
  if (owners.length > 1) return `provider:multiple:${owners.length}`;
  return redactSensitiveText(owners[0] ?? "provider").replace(/[^A-Za-z0-9:._~-]/g, "?").slice(0, 160);
}

export function roleSummaries(rows: ObservedProcess[]): Array<Record<string, unknown>> {
  const roles = new Map<string, ObservedProcess[]>();
  for (const row of rows) roles.set(row.role, [...(roles.get(row.role) ?? []), row]);
  return [...roles].map(([role, items]) => ({
    process_count: items.length,
    role,
    rss_bytes: items.reduce((total, item) => total + item.rss_bytes, 0),
    top: publicProcesses([...items].sort((left, right) => right.rss_bytes - left.rss_bytes).slice(0, 3))
  })).sort((left, right) => Number(right.rss_bytes) - Number(left.rss_bytes));
}

export function publicProcesses(rows: ObservedProcess[]): Array<Record<string, unknown>> {
  return rows.map((row) => ({
    owner: row.owner, pid: row.pid, ppid: row.ppid, role: row.role, rss_bytes: row.rss_bytes, started_at: row.started_at
  }));
}

export function isMemoryProbe(command: string): boolean {
  const value = rawCommand(command);
  return value.includes("ps -axo pid=,ppid=,pgid=,rss=,lstart=,command=") || value.includes("/usr/bin/footprint -f bytes --noCategories");
}

export function isProcessRow(value: ProcessTreeEntry | undefined): value is ProcessTreeEntry { return value !== undefined; }

export class MemoryBudgetTracker {
  idleBaselineBytes?: number;
  lastRunObservedAt?: number;
  private consecutiveHard = 0;
  private consecutiveSoft = 0;
  private activeAlert = '';
  private healthyNotified = false;
  constructor(private readonly options: ProcessGroupMemoryOptions,
    private readonly sampleIntervalMs: () => number, private readonly now: () => Date) {}

status(
    phase: ProcessMemoryPhase,
    measurement: { group_bytes: number; main_bytes: number; source: FootprintMeasurementSource },
    p95RSS: number,
    mainRSS: number,
    groupRSS: number,
    now: Date,
    footprintAttempted: boolean
  ): Record<string, unknown> {
    const group = phase === "run"
      ? PROCESS_GROUP_MEMORY_BUDGETS.active_run_group_rss_p95_bytes
      : PROCESS_GROUP_MEMORY_BUDGETS.idle_group_rss_p95_bytes;
    const main = PROCESS_GROUP_MEMORY_BUDGETS.idle_main_rss_bytes;
    const postRun = this.postRunStatus(phase, groupRSS, now);
    const measurementPending = this.options.footprint !== false && !footprintAttempted;
    const hardExceeded = !measurementPending && (measurement.group_bytes > group.hard
      || (phase !== "run" && measurement.main_bytes > main.hard)
      || postRun.hard_exceeded);
    const softExceeded = !measurementPending && (measurement.group_bytes > group.soft
      || (phase !== "run" && measurement.main_bytes > main.soft)
      || postRun.soft_exceeded);
    this.consecutiveHard = hardExceeded ? this.consecutiveHard + 1 : 0;
    this.consecutiveSoft = softExceeded ? this.consecutiveSoft + 1 : 0;
    const requiredHardSamples = Math.ceil(PROCESS_GROUP_MEMORY_BUDGETS.alert_after_ms.hard / this.sampleIntervalMs());
    const requiredSoftSamples = Math.ceil(PROCESS_GROUP_MEMORY_BUDGETS.alert_after_ms.soft / this.sampleIntervalMs());
    const alertingHard = this.consecutiveHard >= requiredHardSamples;
    const alertingSoft = this.consecutiveSoft >= requiredSoftSamples;
    return {
      auto_restart: false,
      alert_after_ms: PROCESS_GROUP_MEMORY_BUDGETS.alert_after_ms,
      consecutive_hard: this.consecutiveHard,
      consecutive_soft: this.consecutiveSoft,
      required_consecutive_hard: requiredHardSamples,
      required_consecutive_soft: requiredSoftSamples,
      group_rss_p95_bytes: p95RSS,
      hard_bytes: group.hard,
      main_hard_bytes: phase === "run" ? null : main.hard,
      main_rss_bytes: mainRSS,
      main_soft_bytes: phase === "run" ? null : main.soft,
      measured_group_bytes: measurement.group_bytes,
      measured_main_bytes: measurement.main_bytes,
      measurement_source: measurement.source,
      measurement_ready: !measurementPending,
      post_run: postRun.public,
      soft_bytes: group.soft,
      status: measurementPending ? "measurement_pending" : alertingHard ? "hard_exceeded" : alertingSoft ? "soft_exceeded" : hardExceeded ? "hard_pending" : softExceeded ? "soft_pending" : "within_budget"
    };
  }

  private postRunStatus(phase: ProcessMemoryPhase, groupRSS: number, now: Date): {
    hard_exceeded: boolean;
    public: Record<string, unknown>;
    soft_exceeded: boolean;
  } {
    const baseline = this.idleBaselineBytes;
    const lastRun = this.lastRunObservedAt;
    const ttl = this.options.providerRuntime?.()?.idle_ttl_ms ?? 15_000;
    if (phase === "run" || baseline === undefined || lastRun === undefined) {
      return { hard_exceeded: false, soft_exceeded: false, public: {
        baseline_rss_bytes: baseline ?? null,
        status: phase === "run" ? "run_active" : baseline === undefined ? "baseline_unavailable" : "not_pending",
        ttl_ms: ttl
      } };
    }
    const dueAt = lastRun + ttl;
    const delta = Math.max(0, groupRSS - baseline);
    if (now.getTime() < dueAt) return { hard_exceeded: false, soft_exceeded: false, public: {
      baseline_rss_bytes: baseline, delta_bytes: delta, due_at: new Date(dueAt).toISOString(), status: "ttl_pending", ttl_ms: ttl
    } };
    const hard = delta > PROCESS_GROUP_MEMORY_BUDGETS.post_run_delta_bytes.hard;
    const soft = delta > PROCESS_GROUP_MEMORY_BUDGETS.post_run_delta_bytes.soft;
    if (!soft) this.lastRunObservedAt = undefined;
    return { hard_exceeded: hard, soft_exceeded: soft, public: {
      baseline_rss_bytes: baseline, delta_bytes: delta, due_at: new Date(dueAt).toISOString(), status: hard ? "hard_exceeded" : soft ? "soft_exceeded" : "recovered", ttl_ms: ttl
    } };
  }

alert(phase: ProcessMemoryPhase, budget: Record<string, unknown>, rows: ObservedProcess[], sampleValue: Record<string, unknown>): void {
    const status = String(budget.status ?? "");
    const key = status === "hard_exceeded" ? `${phase}:hard` : status === "soft_exceeded" ? `${phase}:soft` : "";
    if (!key) {
      if (status === "within_budget" && (!this.healthyNotified || this.activeAlert !== "")) {
        try {
          this.options.onRecovery?.({
            budget,
            phase,
            sampled_at: String(sampleValue?.sampled_at ?? this.now().toISOString())
          });
        } catch (error) {
          console.error(JSON.stringify({
            event: "runner.process_group_memory_recovery_write_failed",
            error: redactSensitiveText(error instanceof Error ? error.message : String(error))
          }));
        }
        this.healthyNotified = true;
      }
      this.activeAlert = "";
      return;
    }
    if (this.activeAlert === key) return;
    this.activeAlert = key;
    this.healthyNotified = false;
    const level = key.endsWith(":hard") ? "hard" : "soft";
    try {
      this.options.onAlert?.({
        budget,
        level,
        phase,
        sample: {
          sampled_at: sampleValue?.sampled_at,
          top_by_rss: publicProcesses([...rows].sort((left, right) => right.rss_bytes - left.rss_bytes).slice(0, 5))
        }
      });
    } catch (error) {
      console.error(JSON.stringify({
        event: "runner.process_group_memory_alert_write_failed",
        error: redactSensitiveText(error instanceof Error ? error.message : String(error))
      }));
    }
  }
}

export class MemoryFootprintProbe {
  value?: FootprintState;
  attempted = false;
  private generation = 0;
  private inFlight = false;
  constructor(private readonly options: ProcessGroupMemoryOptions,
    private readonly inspectRows: () => ObservedProcess[], private readonly runnerPid: () => number,
    private readonly now: () => Date) {}

  invalidate(): void {
    this.generation += 1;
    this.value = undefined;
    this.attempted = false;
  }

measurement(
    rows: ObservedProcess[],
    p95RSS: number,
    mainRSS: number,
    now: Date
  ): { group_bytes: number; main_bytes: number; source: FootprintMeasurementSource } {
    const footprint = this.value;
    const observedAt = Date.parse(footprint?.observed_at ?? "");
    const footprintInterval = this.options.footprintIntervalMs ?? 60_000;
    const maxAge = Math.max(PROCESS_GROUP_MEMORY_FRESHNESS_MS, footprintInterval * 2);
    if (footprint && footprint.bytes > 0 && footprint.main_bytes > 0
      && footprint.by_identity.size > 0
      && Number.isFinite(observedAt) && now.getTime() - observedAt <= maxAge) {
      let covered = 0;
      let groupBytes = 0;
      let measuredMain = mainRSS;
      for (const row of rows) {
        const physical = footprint.by_identity.get(row.identity);
        if (physical === undefined) {
          groupBytes += row.rss_bytes;
          continue;
        }
        covered += 1;
        groupBytes += physical;
        if (row.pid === this.runnerPid()) measuredMain = physical;
      }
      if (covered > 0) return {
        group_bytes: groupBytes,
        main_bytes: measuredMain,
        source: covered === rows.length ? "footprint" : "footprint+rss"
      };
    }
    return { group_bytes: p95RSS, main_bytes: mainRSS, source: "rss" };
  }

refresh(rows: ObservedProcess[], now: Date): void {
    if (this.options.footprint === false) return;
    if (this.inFlight) return;
    const previous = Date.parse(this.value?.observed_at ?? "");
    const currentIdentities = new Set(rows.map((row) => row.identity));
    const measuredIdentities = new Set(this.value?.by_identity.keys() ?? []);
    const membershipChanged = currentIdentities.size !== measuredIdentities.size
      || [...currentIdentities].some((identity) => !measuredIdentities.has(identity));
    if (!membershipChanged && Number.isFinite(previous)
      && now.getTime() - previous < (this.options.footprintIntervalMs ?? 60_000)) return;
    const expected = new Map(rows.map((row) => [row.pid, row.identity]));
    const generation = this.generation;
    this.inFlight = true;
    void (this.options.footprint ?? collectMacOSFootprint)([...expected.keys()]).then((values) => {
      if (generation !== this.generation) return;
      const live = new Map(this.inspectRows().map((row) => [row.pid, row.identity]));
      const valid = [...values].filter(([pid]) => live.get(pid) === expected.get(pid));
      const validValues = new Map(valid);
      this.value = {
        bytes: valid.reduce((total, [, bytes]) => total + bytes, 0),
        by_identity: new Map(valid.map(([pid, bytes]) => [expected.get(pid)!, bytes])),
        main_bytes: validValues.get(this.runnerPid()) ?? 0,
        observed_at: this.now().toISOString(),
        process_count: valid.length
      };
    }).catch(() => {}).finally(() => {
      if (generation === this.generation) this.attempted = true;
      this.inFlight = false;
    });
  }
}

const memoryAlertLastLogged = new WeakMap<RunnerDatabase, Map<string, number>>();
const MEMORY_ALERT_LOG_COOLDOWN_MS = 10 * 60_000;

export function writeProcessGroupMemoryAlert(database: RunnerDatabase, alert: ProcessMemoryBudgetAlert): void {
  const key = `${alert.level}:${alert.phase}`;
  const nowMs = Date.now();
  let cache = memoryAlertLastLogged.get(database);
  if (!cache) {
    cache = new Map();
    memoryAlertLastLogged.set(database, cache);
  }
  const event = {
    event: "runner.process_group_memory_budget_exceeded",
    level: alert.level,
    phase: alert.phase,
    budget: alert.budget,
    sample: alert.sample
  };
  // The cooldown only throttles the log line. The Guardian alert is always
  // written, so an incident that recovered and re-fires within the cooldown
  // is reopened instead of staying resolved while memory is over budget.
  const prev = cache.get(key);
  if (prev === undefined || nowMs - prev >= MEMORY_ALERT_LOG_COOLDOWN_MS) {
    cache.set(key, nowMs);
    console.warn(JSON.stringify(event));
  }
  upsertCanonicalProcessGroupMemoryAlert(database, alert, event);
}

export { PROCESS_GROUP_MEMORY_ALERT_TYPE };

export const PROCESS_GROUP_MEMORY_ALERT_GROUP = "runner-memory";

export function upsertCanonicalProcessGroupMemoryAlert(
  database: RunnerDatabase,
  alert: ProcessMemoryBudgetAlert,
  event: Record<string, unknown>
): void {
  const all = listPiGuardianAlerts(database, {
    alertType: PROCESS_GROUP_MEMORY_ALERT_TYPE
  });
  const active = ["open", "acked"].flatMap((status) => listPiGuardianAlerts(database, {
    alertType: PROCESS_GROUP_MEMORY_ALERT_TYPE,
    status
  }));
  const canonical = active.find((item) => item.run_group_id === PROCESS_GROUP_MEMORY_ALERT_GROUP)
    ?? all.find((item) => item.run_group_id === PROCESS_GROUP_MEMORY_ALERT_GROUP);
  const peakSeverity = highestMemorySeverity([
    ...active.map((item) => item.severity),
    alert.level === "hard" ? "urgent" : "high"
  ]);
  const previousPeak = highestMemorySeverity(active.map((item) => item.severity));
  const previousPeakAcked = active.some((item) => item.status === "acked" && severityRank(item.severity) === severityRank(previousPeak));
  const status = previousPeakAcked && severityRank(peakSeverity) <= severityRank(previousPeak) ? "acked" : "open";
  const sampledAt = String(alert.sample.sampled_at ?? new Date().toISOString());
  const startedAt = active.map(guardianIncidentFirstSeenAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? sampledAt;
  const evidence = { ...event, incident_started_at: startedAt, incident_peak_level: peakSeverity === "urgent" ? "hard" : "soft" };
  for (const legacy of active.filter((item) => item.id !== canonical?.id)) {
    resolvePiGuardianAlert(database, legacy.id, {
      evidence_json: {
        event: "runner.process_group_memory_alert_consolidated",
        canonical_run_group_id: PROCESS_GROUP_MEMORY_ALERT_GROUP
      },
      message: "Runner process-group memory alert consolidated into the canonical incident"
    });
  }
  if (canonical) {
    updatePiGuardianAlert(database, canonical.id, {
      evidence_json: evidence,
      message: "Runner process-group memory budget exceeded",
      severity: peakSeverity,
      status,
      watchdog_seen_at: sampledAt
    });
    return;
  }
  upsertPiGuardianAlert(database, {
    alert_type: PROCESS_GROUP_MEMORY_ALERT_TYPE,
    evidence_json: evidence,
    message: "Runner process-group memory budget exceeded",
    run_group_id: PROCESS_GROUP_MEMORY_ALERT_GROUP,
    severity: peakSeverity,
    watchdog_seen_at: sampledAt,
    status
  });
}

export function resolveRecoveredProcessGroupMemoryAlerts(
  database: RunnerDatabase,
  recovery: ProcessMemoryBudgetRecovery
): number {
  let resolved = 0;
  for (const status of ["open", "acked"] as const) {
    for (const alert of listPiGuardianAlerts(database, {
      alertType: PROCESS_GROUP_MEMORY_ALERT_TYPE,
      status
    })) {
      resolvePiGuardianAlert(database, alert.id, {
        evidence_json: {
          event: "runner.process_group_memory_budget_recovered",
          incident_started_at: guardianIncidentFirstSeenAt(alert),
          phase: recovery.phase,
          sampled_at: recovery.sampled_at,
          status: recovery.budget.status
        },
        message: "Runner process-group memory recovered within budget",
        watchdog_seen_at: recovery.sampled_at
      });
      resolved += 1;
    }
  }
  return resolved;
}
