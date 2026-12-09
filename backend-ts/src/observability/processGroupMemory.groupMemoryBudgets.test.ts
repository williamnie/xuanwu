import { expect, test, spyOn, describe } from "bun:test";
import { collectMacOSFootprint, PROCESS_GROUP_MEMORY_BUDGETS, ProcessGroupMemoryObserver, resolveRecoveredProcessGroupMemoryAlerts, type ProcessMemoryBudgetAlert, writeProcessGroupMemoryAlert } from "./processGroupMemory.ts";
import { MIB, fixtureRows, row, memoryUsage, tickingClock, Snapshot, trackDatabase } from "./processGroupMemoryTestFixtures.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardianAlertPresentation } from "../pi/guardian/guardianAlertPresentation.ts";
import { openDatabase } from "../db/database.ts";
import { listPiGuardianAlerts } from "../db/repositories/pi.ts";
import { ackPiGuardianAlert, upsertPiGuardianAlert } from "../db/repositories/pi/guardianAlerts.ts";

describe("runner process-group memory observer", () => {
  test("includes the split Agentic Worker in the authoritative physical process group", async () => {
    const rows = [
      row(50, 1, 200, "Mon Jul 20 00:00:00 2026\txuanwu-core"),
      row(60, 50, 170, "Mon Jul 20 00:01:00 2026\txuanwu-agentic")
    ];
    const observer = new ProcessGroupMemoryObserver({
      agenticActivity: () => ({ in_flight: 1, last_activity_at: "2026-07-27T03:00:00.000Z" }),
      footprint: async () => new Map([[50, 190 * MIB], [60, 150 * MIB]]),
      inspect: () => rows,
      memoryUsage: () => memoryUsage(200),
      now: () => new Date("2026-07-27T03:00:00.000Z"),
      runnerPid: 50
    });

    observer.sample();
    await Bun.sleep(0);
    const snapshot = observer.sample() as Snapshot;
    expect(snapshot).toMatchObject({
      aggregate: { footprint_bytes: 340 * MIB, footprint_process_count: 2, process_count: 2 },
      budget: { measured_group_bytes: 340 * MIB, measurement_source: "footprint", status: "within_budget" },
      phase: "run"
    });
    expect(snapshot.roles).toContainEqual(expect.objectContaining({ process_count: 1, role: "agentic-worker" }));
    expect(snapshot.top_by_rss).toContainEqual(expect.objectContaining({ owner: "runner:agentic", pid: 60 }));
  });

  test("tracks PID reuse and retains observed short-lived descendants", () => {
    let rows = fixtureRows(180, 20);
    const observer = new ProcessGroupMemoryObserver({
      footprint: async () => new Map(),
      inspect: () => rows,
      memoryUsage: () => memoryUsage(180),
      now: tickingClock(),
      runnerPid: 50
    });
    observer.sample();
    rows = [rows[0]!, {
      ...rows[1]!,
      command: "Tue Jul 21 01:00:00 2026\t/opt/codex app-server"
    }];
    const snapshot = observer.sample() as Snapshot;

    expect(snapshot.recently_exited).toEqual([expect.objectContaining({
      pid: 100,
      peak_rss_bytes: 20 * MIB,
      started_at: "Mon Jul 20 01:00:00 2026"
    })]);
    expect(snapshot.top_by_rss).toContainEqual(expect.objectContaining({
      pid: 100,
      started_at: "Tue Jul 21 01:00:00 2026"
    }));
  });

  test("uses a fresh complete macOS footprint for budgets while retaining RSS diagnostics", async () => {
    const rows = fixtureRows(200, 130);
    const observer = new ProcessGroupMemoryObserver({
      footprint: async (pids) => new Map(pids.map((pid) => [pid, pid === 50 ? 190 * MIB : 80 * MIB])),
      footprintIntervalMs: 60_000,
      inspect: () => rows,
      memoryUsage: () => memoryUsage(198),
      now: tickingClock(),
      runnerPid: 50
    });

    observer.sample();
    await Bun.sleep(0);
    const snapshot = observer.sample() as Snapshot;

    expect(snapshot).toMatchObject({
      aggregate: { footprint_bytes: 270 * MIB, rss_p95_bytes: 330 * MIB },
      measurement: { physical_memory_probe: "ready", source: "footprint" },
      budget: {
        measured_group_bytes: 270 * MIB,
        measured_main_bytes: 190 * MIB,
        measurement_source: "footprint",
        status: "within_budget"
      }
    });
  });

  test("keeps the budget pending until the first physical measurement completes", async () => {
    let complete!: (value: Map<number, number>) => void;
    const observer = new ProcessGroupMemoryObserver({
      footprint: () => new Promise((resolve) => { complete = resolve; }),
      inspect: () => fixtureRows(300, 50),
      memoryUsage: () => memoryUsage(300),
      now: tickingClock(),
      runnerPid: 50
    });

    expect((observer.sample() as Snapshot).budget).toMatchObject({
      measurement_ready: false,
      status: "measurement_pending"
    });
    complete(new Map([[50, 180 * MIB], [100, 70 * MIB]]));
    await Bun.sleep(0);
    expect((observer.sample() as Snapshot).budget).toMatchObject({
      measured_group_bytes: 250 * MIB,
      measurement_ready: true,
      measurement_source: "footprint",
      status: "within_budget"
    });
  });

  test("collects macOS physical footprint without invoking the suspending footprint executable", async () => {
    const values = await collectMacOSFootprint([process.pid]);
    if (process.platform !== "darwin") {
      expect(values.size).toBe(0);
      return;
    }
    expect(values.get(process.pid)).toBeGreaterThan(0);
  });

  test("uses RSS only for descendants that appeared after the last footprint instead of discarding physical memory", async () => {
    let rows = fixtureRows(200, 130);
    const observer = new ProcessGroupMemoryObserver({
      footprint: async (pids) => new Map(pids.map((pid) => [
        pid,
        pid === 50 ? 190 * MIB : pid === 100 ? 80 * MIB : 10 * MIB
      ])),
      footprintIntervalMs: 60_000,
      inspect: () => rows,
      memoryUsage: () => memoryUsage(198),
      now: tickingClock(),
      runnerPid: 50
    });

    observer.sample();
    await Bun.sleep(0);
    rows = [...rows, row(101, 100, 10, "Mon Jul 20 01:01:00 2026\t/tool-host")];
    const snapshot = observer.sample() as Snapshot;

    expect(snapshot.budget).toMatchObject({
      measured_group_bytes: 280 * MIB,
      measured_main_bytes: 190 * MIB,
      measurement_source: "footprint+rss",
      status: "within_budget"
    });
    await Bun.sleep(0);
    expect((observer.sample() as Snapshot).budget).toMatchObject({
      measured_group_bytes: 280 * MIB,
      measurement_source: "footprint",
      status: "within_budget"
    });
  });

  test("requires the process group to return to its measured idle baseline after provider TTL", () => {
    let activeRuns = 0;
    let groupMiB = 250;
    let nowMs = Date.parse("2026-07-20T00:00:00.000Z");
    const observer = new ProcessGroupMemoryObserver({
      activeRuns: () => activeRuns,
      footprint: false,
      inspect: () => fixtureRows(180, groupMiB - 180),
      memoryUsage: () => memoryUsage(180),
      now: () => new Date(nowMs),
      providerRuntime: () => ({ idle_ttl_ms: 15_000, owners: [] }),
      runnerPid: 50
    });
    observer.sample();
    activeRuns = 1;
    groupMiB = 600;
    nowMs += 1_000;
    observer.sample();
    activeRuns = 0;
    groupMiB = 350;
    nowMs += 16_000;
    let snapshot = observer.sample() as Snapshot;
    for (let sample = 1; sample < PROCESS_GROUP_MEMORY_BUDGETS.consecutive.hard; sample += 1) {
      nowMs += 1_000;
      snapshot = observer.sample() as Snapshot;
    }

    expect(snapshot.budget).toMatchObject({
      post_run: { baseline_rss_bytes: 250 * MIB, delta_bytes: 100 * MIB, status: "hard_exceeded", ttl_ms: 15_000 },
      status: "hard_exceeded"
    });
  });
  test("publishes explicit soft and hard thresholds instead of the former one-gigabyte ceiling", () => {
    expect(PROCESS_GROUP_MEMORY_BUDGETS).toMatchObject({
      alert_after_ms: { hard: 180_000, soft: 180_000 },
      consecutive: { hard: 180, soft: 180 },
      idle_main_rss_bytes: { hard: 384 * MIB, soft: 320 * MIB },
      idle_group_rss_p95_bytes: { hard: 448 * MIB, soft: 384 * MIB },
      active_run_group_rss_p95_bytes: { hard: 896 * MIB, soft: 768 * MIB },
      post_run_delta_bytes: { hard: 96 * MIB },
      soak_drift_bytes: { hard: 128 * MIB }
    });
    expect(JSON.stringify(PROCESS_GROUP_MEMORY_BUDGETS)).not.toContain(String(1024 * MIB));
  });

  test("deduplicates a redacted budget alert into the existing Guardian Attention surface", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-memory-alert-"));
    const database = await openDatabase({ dbPath: join(root, "runner.db"), stateDir: root }).then(trackDatabase);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const alert: ProcessMemoryBudgetAlert = {
      budget: { hard_bytes: 320 * MIB, status: "hard_exceeded" },
      level: "hard",
      phase: "idle",
      sample: { top_by_rss: [{ owner: "runner", pid: 50, role: "runner", rss_bytes: 330 * MIB }] }
    };
    try {
      writeProcessGroupMemoryAlert(database, alert);
      writeProcessGroupMemoryAlert(database, alert);
      const stored = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" });
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        run_group_id: "runner-memory",
        severity: "urgent",
        status: "open",
        ui_visible: 1
      });
      expect(stored[0]?.evidence_json).toContain('"pid":50');
      // The repeat inside the log cooldown is persisted but not logged again.
      expect(warn).toHaveBeenCalledTimes(1);

      // Recovered and over budget again within the cooldown: the incident reopens.
      expect(resolveRecoveredProcessGroupMemoryAlerts(database, {
        budget: { status: "within_budget" }, phase: "idle", sampled_at: "2026-12-09T05:00:00.000Z"
      })).toBe(1);
      expect(listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "open" })).toHaveLength(0);
      writeProcessGroupMemoryAlert(database, alert);
      expect(listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "open" })).toHaveLength(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("consolidates soft and hard transitions into one incident and reopens only on escalation", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-memory-levels-"));
    const database = await openDatabase({ dbPath: join(root, "runner.db"), stateDir: root }).then(trackDatabase);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      writeProcessGroupMemoryAlert(database, {
        budget: { status: "soft_exceeded" }, level: "soft", phase: "idle", sample: {}
      });
      let incident = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" })[0]!;
      expect(incident).toMatchObject({ run_group_id: "runner-memory", severity: "high", status: "open" });
      ackPiGuardianAlert(database, incident.id);

      writeProcessGroupMemoryAlert(database, {
        budget: { status: "soft_exceeded" }, level: "soft", phase: "idle", sample: {}
      });
      incident = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" })[0]!;
      expect(incident).toMatchObject({ severity: "high", status: "acked" });

      writeProcessGroupMemoryAlert(database, {
        budget: { status: "hard_exceeded" }, level: "hard", phase: "idle", sample: {}
      });
      const active = [
        ...listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "open" }),
        ...listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "acked" })
      ];
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ run_group_id: "runner-memory", severity: "urgent", status: "open" });
    } finally {
      warn.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("consolidates legacy per-level incidents without losing an acknowledgement of the peak", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-memory-legacy-"));
    const database = await openDatabase({ dbPath: join(root, "runner.db"), stateDir: root }).then(trackDatabase);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      upsertPiGuardianAlert(database, {
        alert_type: "runner_process_group_memory_budget", evidence_json: {}, message: "legacy soft",
        run_group_id: "runner-memory:idle:soft", severity: "high", status: "open"
      });
      upsertPiGuardianAlert(database, {
        alert_type: "runner_process_group_memory_budget", evidence_json: {}, message: "legacy hard",
        run_group_id: "runner-memory:idle:hard", severity: "urgent", status: "acked"
      });

      writeProcessGroupMemoryAlert(database, {
        budget: { status: "soft_exceeded" }, level: "soft", phase: "idle", sample: {}
      });

      const active = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "acked" });
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ run_group_id: "runner-memory", severity: "urgent" });
      expect(listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "resolved" }))
        .toHaveLength(2);
    } finally {
      warn.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("resolves open and acknowledged memory incidents after a healthy sample", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-memory-recovery-"));
    const database = await openDatabase({ dbPath: join(root, "runner.db"), stateDir: root }).then(trackDatabase);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      upsertPiGuardianAlert(database, {
        alert_type: "runner_process_group_memory_budget", evidence_json: {}, message: "open memory alert",
        run_group_id: "runner-memory", severity: "urgent", status: "open"
      });
      upsertPiGuardianAlert(database, {
        alert_type: "runner_process_group_memory_budget", evidence_json: {}, message: "legacy acked alert",
        run_group_id: "runner-memory:run:hard", severity: "urgent", status: "acked"
      });

      const resolved = resolveRecoveredProcessGroupMemoryAlerts(database, {
        budget: { status: "within_budget" }, phase: "idle", sampled_at: "2026-07-21T03:46:49Z"
      });

      expect(resolved).toBe(2);
      expect(listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget", status: "resolved" }))
        .toHaveLength(2);
    } finally {
      warn.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("reopens the canonical memory incident instead of creating alert history on every recovery flap", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-memory-reopen-"));
    const database = await openDatabase({ dbPath: join(root, "runner.db"), stateDir: root }).then(trackDatabase);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      writeProcessGroupMemoryAlert(database, {
        budget: { status: "soft_exceeded" }, level: "soft", phase: "idle", sample: {}
      });
      const original = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" })[0]!;
      const firstSeen = Date.parse(original.created_at);
      const recurrence = firstSeen + 24 * 60 * 60_000;
      const at = (ms: number) => new Date(ms).toISOString();
      resolveRecoveredProcessGroupMemoryAlerts(database, {
        budget: { status: "within_budget" }, phase: "idle", sampled_at: at(firstSeen + 60_000)
      });
      writeProcessGroupMemoryAlert(database, {
        budget: { status: "soft_exceeded" }, level: "soft", phase: "run", sample: { sampled_at: at(recurrence) }
      });
      const reopened = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" })[0]!;
      expect(guardianAlertPresentation(reopened, new Date(recurrence + 60_000))).toMatchObject({
        first_seen_at: at(recurrence), requires_user: false
      });

      writeProcessGroupMemoryAlert(database, {
        budget: { status: "hard_exceeded" }, level: "hard", phase: "run", sample: { sampled_at: at(recurrence + 10 * 60_000) }
      });
      const stored = listPiGuardianAlerts(database, { alertType: "runner_process_group_memory_budget" });
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        id: original.id,
        run_group_id: "runner-memory",
        severity: "urgent",
        status: "open"
      });
      expect(guardianAlertPresentation(stored[0]!, new Date(recurrence + 15 * 60_000))).toMatchObject({
        first_seen_at: at(recurrence), requires_user: true
      });
    } finally {
      warn.mockRestore();
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
