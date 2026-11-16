import { afterEach, expect, test } from "bun:test";
import { createIssueLogPersistence } from "./issueLogPersistence.ts";
import { createIssueLogPersistence as legacyPersistence } from "./issueLogPersistence.buffer.ts";
import { normalizeCodexEvent } from "../providers/codex/events.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { runtimeFixture } from "./providerRuntimeTestFixtures.ts";
import { createIssueRun } from "../db/repositories/issueRuns.ts";
import { providerEventSink } from "./providerRuntime.events.ts";
import { persistRuntimeEvent } from "./providerRuntime.persistence.ts";
import { costEvent } from "./issueLogPersistenceTestFixtures.ts";

const originalDebug = process.env.XUANWU_RUN_LOG_DEBUG;
afterEach(() => {
  if (originalDebug === undefined) delete process.env.XUANWU_RUN_LOG_DEBUG;
  else process.env.XUANWU_RUN_LOG_DEBUG = originalDebug;
});

function fixtureEvents(): ProviderEvent[] {
  const events: ProviderEvent[] = [];
  for (let n = 0; n < 40; n++) {
    for (const method of ["item/started", "item/completed"]) events.push(normalizeCodexEvent({ method,
      params: { threadId: "s", turnId: "t", item: { id: `cmd-${n}`, type: "commandExecution",
        command: "bun test", status: "completed", exitCode: 0, aggregatedOutput: "ok" } } }));
    events.push(normalizeCodexEvent({ method: "item/agentMessage/delta", params: { threadId: "s", turnId: "t", itemId: "msg", delta: "hello" } }));
    events.push(normalizeCodexEvent({ method: "turn/diff/updated", params: { threadId: "s", turnId: "t", diff: "+line" } }));
  }
  events.push(costEvent(42));
  events.push(normalizeCodexEvent({ method: "turn/completed", params: { threadId: "s", turn: { id: "t", status: "interrupted", extra: "private-body" } } }));
  return events;
}

test("Codex fixture writes only normalized facts by default and debug restores legacy rows", async () => {
  const counts: number[] = [];
  const bodies: unknown[][] = [];
  for (const variant of ["before-normal", "before", "default", "debug"] as const) {
    process.env.XUANWU_RUN_LOG_DEBUG = variant === "debug" ? "1" : "0";
    const f = await runtimeFixture("normal");
    const run = createIssueRun(f.db, f.issueId);
    const input = { database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input" };
    if (variant === "before" || variant === "before-normal") {
      const saved: ProviderEvent[] = [];
      const sink = legacyPersistence(event => saved.push(event), { mode: variant === "before" ? "debug" : "normal" });
      fixtureEvents().forEach(event => sink.push(event));
      sink.flush();
      for (const event of saved) await persistRuntimeEvent(input, event, run.id, 1);
    } else {
      const sink = providerEventSink(input, run.id, 1);
      fixtureEvents().forEach(event => sink.push(event));
      await sink.flush();
    }
    const logs = f.db.sqlite.query<{ payload: string }, []>("select payload from issue_events where type='issue.log' order by id").all().map(row => JSON.parse(row.payload));
    counts.push(logs.length);
    bodies.push(logs);
    if (variant === "default") {
      expect(logs).toHaveLength(2);
      expect(logs.every(row => row.run_event?.terminal || row.run_event?.cost)).toBe(true);
      expect(logs.every(row => !('raw_payload' in row) && !('payload' in row))).toBe(true);
      expect(JSON.stringify(logs)).not.toContain("private-body");
    }
  }
  expect(bodies[3]).toEqual(bodies[1]);
  expect(counts).toEqual([82, 124, 2, 124]);
  console.log("#1084 issue.log rows old-normal/old-debug/default/debug", counts);
});

test("Codex retains approvals, errors, interrupts and usage without provider body copies", () => {
  delete process.env.XUANWU_RUN_LOG_DEBUG;
  const saved: ProviderEvent[] = [];
  const sink = createIssueLogPersistence(event => saved.push(event), { mode: "normal" });
  for (const kind of ["approval_requested", "approval_resolved", "error", "completed"] as const) {
    sink.push({ provider: "codex", type: kind, text: "fact", payload: { secretBody: true },
      raw: { method: "item/commandExecution/requestApproval", payload: "private-body" },
      runEvent: normalizedRunEvent({ provider: "codex", kind, outcome: kind === "completed" ? "interrupted" : "running",
        terminal: kind === "completed", method: "fact" }) });
  }
  sink.push(costEvent(1)); sink.push(costEvent(2)); sink.flush();
  expect(saved).toHaveLength(5);
  expect(saved.at(-1)?.runEvent?.cost?.usage.total_tokens).toBe(2);
  expect(saved.every(event => event.raw?.payload === undefined && event.payload === undefined)).toBe(true);
});

test("debug environment does not change Claude persistence", () => {
  const events = fixtureEvents().map(event => ({ ...event, provider: "claude" as const }));
  const before: ProviderEvent[] = [], after: ProviderEvent[] = [];
  process.env.XUANWU_RUN_LOG_DEBUG = "1";
  const legacy = legacyPersistence(event => before.push(event), { mode: "normal" });
  const current = createIssueLogPersistence(event => after.push(event), { mode: "normal" });
  for (const event of events) { legacy.push(event); current.push(event); }
  legacy.flush(); current.flush();
  expect(after).toEqual(before);
});
