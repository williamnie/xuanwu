import { expect, test, describe } from "bun:test";
import type { RunnerDatabase } from "../db/database.ts";
import { getPiGuardianWatchdogStatus, createPiGuardianEvent, listIssueSupervisorEvents, listPiActions, listPiGuardianDecisions, listPiGuardianEvents, pausePiHeartbeat } from "../db/repositories/pi.ts";
import { createPiAgenticScheduler, createPiAutoManageScheduler, createPiGuardianScheduler, runPiAutoManageCycle, runScheduleLayerCycle } from "./piAutoManageScheduler.ts";
import { FakePiCycleRunner, SlowSupervisorDatabase, FakeClock, openFixtureDatabase, insertManagedProject, waitUntil, insertProject, insertSettings, NOW, validDecision, resumeDecision, insertIssueRunSession, ResumeProvider, insertDelegation, heartbeatRunCount } from "./piAutoManageSchedulerTestFixtures.ts";

describe("PI auto-manage scheduler", () => {
  test("keeps scheduled maintenance deterministic without ambient project LLM sessions", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    const clock = new FakeClock();
    insertManagedProject(db, "enabled");
    const scheduler = createPiAutoManageScheduler({
      clock,
      database: db,
      intervalMs: 1000,
      runProjectCycle: runner.run.bind(runner)
    });

    scheduler.start();
    expect(clock.timers.map((timer) => timer.delayMs)).toEqual([1000]);
    await clock.runNext();

    expect(runner.calls).toEqual([]);
    await waitUntil(() => clock.timers.length === 1);
    scheduler.stop();
    expect(clock.timers[0]?.canceled).toBe(true);
  });

  test("guardian refreshes the watchdog heartbeat immediately on start", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    const clock = new FakeClock();
    const scheduler = createPiGuardianScheduler({
      clock,
      database: db,
      intervalMs: 1000,
      runProjectCycle: runner.run.bind(runner)
    });

    scheduler.start();
    expect(clock.timers.map((timer) => timer.delayMs)).toEqual([0]);
    await clock.runNext();
    await waitUntil(() => clock.timers.length === 1);
    expect(clock.timers[0]?.delayMs).toBe(1000);
    expect(getPiGuardianWatchdogStatus(db)?.last_seen_at).toBeTruthy();
    scheduler.stop();
  });

  test("throttles supervisor scans separately from the faster schedule tick", async () => {
    const db = await openFixtureDatabase();
    const wrapped = new SlowSupervisorDatabase(db);
    const runner = new FakePiCycleRunner();
    const clock = new FakeClock();
    const errors: unknown[] = [];
    const scheduler = createPiAutoManageScheduler({
      clock, database: wrapped as unknown as RunnerDatabase, intervalMs: 1000,
      onError: (error) => errors.push(error), runProjectCycle: runner.run.bind(runner),
      supervisorIntervalMs: 60_000
    });

    scheduler.start();
    await clock.runNext();
    await waitUntil(() => wrapped.supervisorQueries >= 1 && clock.timers.length === 1);
    const firstScanQueries = wrapped.supervisorQueries;
    await clock.runNext();
    await waitUntil(() => clock.timers.length === 1);

    expect(wrapped.supervisorQueries).toBe(firstScanQueries);
    expect(errors).toEqual([]);
    scheduler.stop();
  });

  test("continues Guardian maintenance without launching project cycles while idle", async () => {
    const db = await openFixtureDatabase();
    const wrapped = new SlowSupervisorDatabase(db);
    const clock = new FakeClock();
    const errors: unknown[] = [];
    const runner = new FakePiCycleRunner();
    insertManagedProject(db, "enabled");
    const scheduler = createPiAutoManageScheduler({
      clock,
      database: wrapped as unknown as RunnerDatabase,
      intervalMs: 5,
      onError: (error) => errors.push(error),
      runProjectCycle: runner.run.bind(runner),
      supervisorIntervalMs: 60_000
    });

    scheduler.start();
    for (let tick = 1; tick <= 4; tick += 1) {
      await clock.runNext();
      await waitUntil(() => wrapped.watchdogWrites === tick && clock.timers.length === 1);
    }

    expect(errors).toEqual([]);
    expect(wrapped.watchdogWrites).toBe(4);
    expect(runner.calls).toEqual([]);
    scheduler.stop();
    expect(clock.timers[0]?.canceled).toBe(true);
  });

  test("reports both Guardian and Agentic scheduler cycles as Core maintenance activity", async () => {
    const db = await openFixtureDatabase();
    const guardianClock = new FakeClock();
    const agenticClock = new FakeClock();
    const runner = new FakePiCycleRunner();
    let activityCalls = 0;
    let inFlight = 0;
    const runWithinActivity = async (operation: () => Promise<unknown>) => {
      activityCalls += 1;
      inFlight += 1;
      try {
        return await operation();
      } finally {
        inFlight -= 1;
      }
    };
    const input = {
      database: db,
      intervalMs: 5,
      runProjectCycle: runner.run.bind(runner),
      runSupervisor: false,
      runWithinActivity
    };
    const guardian = createPiGuardianScheduler({ ...input, clock: guardianClock });
    const agentic = createPiAgenticScheduler({ ...input, clock: agenticClock });

    guardian.start();
    agentic.start();
    await guardianClock.runNext();
    await waitUntil(() => guardianClock.timers.length === 1);
    await agenticClock.runNext();
    await waitUntil(() => agenticClock.timers.length === 1);

    expect(activityCalls).toBe(2);
    expect(inFlight).toBe(0);
    guardian.stop();
    agentic.stop();
  });

  test("supports a one-time initial offset before returning to the normal interval", async () => {
    const db = await openFixtureDatabase();
    const clock = new FakeClock();
    const runner = new FakePiCycleRunner();
    const scheduler = createPiAgenticScheduler({
      clock,
      database: db,
      initialDelayMs: 15_000,
      intervalMs: 30_000,
      runProjectCycle: runner.run.bind(runner),
      runSupervisor: false
    });

    scheduler.start();
    expect(clock.timers.map((timer) => timer.delayMs)).toEqual([15_000]);
    await clock.runNext();
    await waitUntil(() => clock.timers.length === 1);
    expect(clock.timers.map((timer) => timer.delayMs)).toEqual([30_000]);
    scheduler.stop();
  });
  test("keeps Guardian ticking while an independent agentic cycle is awaiting the model", async () => {
    const db = await openFixtureDatabase();
    const wrapped = new SlowSupervisorDatabase(db);
    const guardianClock = new FakeClock();
    const agenticClock = new FakeClock();
    const provider = new ResumeProvider();
    const runner = new FakePiCycleRunner();
    let releaseAgentic = () => {};
    const blocked = new Promise<void>((resolve) => { releaseAgentic = resolve; });
    let agenticActive = false;
    try {
      insertManagedProject(db, "enabled");
      insertIssueRunSession(db, 519, "enabled");
      const input = {
        database: wrapped as unknown as RunnerDatabase,
        intervalMs: 5,
        providers: { codex: provider },
        runProjectCycle: runner.run.bind(runner),
        runSupervisorDecision: async () => {
          agenticActive = true;
          await blocked;
          agenticActive = false;
          return validDecision(resumeDecision());
        },
        watchdogNow: NOW
      };
      const guardian = createPiGuardianScheduler({ ...input, clock: guardianClock });
      const agentic = createPiAgenticScheduler({ ...input, clock: agenticClock });

      guardian.start();
      agentic.start();
      await agenticClock.runNext();
      await waitUntil(() => agenticActive);
      expect(agenticClock.timers).toEqual([]);

      await guardianClock.runNext();
      await waitUntil(() => wrapped.watchdogWrites === 1 && guardianClock.timers.length === 1);
      await guardianClock.runNext();
      await waitUntil(() => wrapped.watchdogWrites === 2 && guardianClock.timers.length === 1);

      expect(agenticActive).toBe(true);
      releaseAgentic();
      await waitUntil(() => !agenticActive && agenticClock.timers.length === 1);
      expect(runner.calls).toEqual([]);
      expect(provider.calls).toEqual([{ prompt: expect.stringContaining("继续"), sessionId: "thread-519" }]);
      guardian.stop();
      agentic.stop();
    } finally {
      releaseAgentic();
    }
  });

  test("idles safely when there are no enabled projects", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    const result = await runPiAutoManageCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result).toEqual({ projects: 0, started: 0, skipped: 0 });
    expect(runner.calls).toEqual([]);
  });

  test("scans every project with a PI binding", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    insertProject(db, "paused", 1);
    insertProject(db, "missing-agent", 1);
    insertManagedProject(db, "enabled");

    const result = await runPiAutoManageCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result).toEqual({ projects: 1, started: 1, skipped: 0 });
    expect(runner.calls).toEqual([{ projectId: "enabled" }]);
  });

  test("does not run auto-managed project cycles while heartbeat is paused", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    insertManagedProject(db, "paused-heartbeat");
    pausePiHeartbeat(db, { scopeId: "paused-heartbeat", scopeType: "project" });

    const result = await runPiAutoManageCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result).toEqual({ projects: 1, started: 0, skipped: 1 });
    expect(runner.calls).toEqual([]);
  });

  test("ignores legacy delegation carriers without launching ambient project cycles", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    insertManagedProject(db, "enabled");
    insertDelegation(db, "delegation-bad", "missing-project");

    const result = await runScheduleLayerCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result.delegations).toEqual({ scanned: 0, started: 0, skipped: 0 });
    expect(result).toMatchObject({ projects: 0, started: 0, skipped: 0, supervisor: { decisions: 0, failed: 0 } });
    expect(runner.calls).toEqual([]);
    expect(heartbeatRunCount(db)).toBe(0);
  });

  test("runs Guardian decision merge during schedule layer cycles", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    createPiGuardianEvent(db, {
      event_type: "guardian.supervisor.candidate",
      id: "scheduled-guardian-signal",
      idempotency_key: "guardian.supervisor.candidate:demo:901:scheduled",
      issue_id: 901,
      normalized_payload_json: { diagnosis_code: "provider_timeout" },
      project_id: "demo",
      severity: "watch",
      source: "supervisor",
      source_event_id: "scheduled-guardian-signal",
      status: "pending"
    });

    const result = await runScheduleLayerCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result.guardianDecisions).toMatchObject({ created: 1, scanned: 1 });
    expect(listPiGuardianDecisions(db, { issueId: 901, projectId: "demo" })).toHaveLength(1);
  });

  test("drains the pending Guardian inbox during one schedule layer cycle", async () => {
    const db = await openFixtureDatabase();
    const runner = new FakePiCycleRunner();
    for (let index = 1; index <= 55; index += 1) {
      createPiGuardianEvent(db, {
        event_type: "guardian.supervisor.candidate",
        id: `scheduled-guardian-signal-${index}`,
        idempotency_key: `guardian.supervisor.candidate:demo:${1000 + index}:scheduled`,
        issue_id: 1000 + index,
        normalized_payload_json: { diagnosis_code: "provider_timeout" },
        project_id: "demo",
        severity: "urgent",
        source: "supervisor",
        source_event_id: `scheduled-guardian-signal-${index}`,
        status: "pending"
      });
    }

    const result = await runScheduleLayerCycle({ database: db, runProjectCycle: runner.run.bind(runner) });

    expect(result.guardianDecisions).toMatchObject({ created: 55, scanned: 55 });
    expect(listPiGuardianEvents(db, { projectId: "demo", status: "pending" })).toEqual([]);
  });

  test("executes approved supervisor resume follow-up during schedule layer cycle", async () => {
    const db = await openFixtureDatabase();
    const provider = new ResumeProvider();
    const runner = new FakePiCycleRunner();
    insertProject(db, "demo", 1);
    insertIssueRunSession(db, 519);
    insertSettings(db, "demo");

    const first = await runScheduleLayerCycle({
      database: db,
      providers: { codex: provider },
      runProjectCycle: runner.run.bind(runner),
      runSupervisorDecision: async () => validDecision(resumeDecision()),
      watchdogNow: NOW
    });

    expect(first.supervisor).toMatchObject({ decisions: 1, failed: 0, signaled: 1 });
    expect(first.guardianActionDispatch).toMatchObject({ completed: 0, failed: 0, scanned: 0 });
    expect(provider.calls).toEqual([{ prompt: expect.stringContaining("继续"), sessionId: "thread-519" }]);
    expect(listPiActions(db, { issueId: 519 })[0]).toMatchObject({
      action_type: "session.resume_followup",
      status: "completed"
    });
    expect(listIssueSupervisorEvents(db, { issueId: 519 }).map((event) => event.event_type)).toContain("result");
  });
});
