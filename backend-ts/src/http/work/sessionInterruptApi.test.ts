import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { reattachProviderEventSink } from "../../runner/providerRuntime.events.ts";
import { normalizeCodexEvent } from "../../providers/codex/events.ts";
import { createDefaultRouter } from "../server.ts";
import type { ExecutorProvider, InterruptInput, ProviderRunInput, SessionMessageInput } from "../../providers/types.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const BASE_URL = "http://127.0.0.1:3008";
const openFixtureDatabase = useTestDatabase();

describe("Bun session interrupt API", () => {
  test("interrupts a persisted Codex session turn without mutating issues", async () => {
    const database = await openFixtureDatabase();
    const provider = new InterruptCaptureProvider();
    upsertAgentSession(database, {
      provider: "codex",
      provider_session_id: "thread-manual",
      raw_ref: { provider_turn_id: "turn-manual" },
      status: "running"
    });

    const response = await createDefaultRouter({
      database,
      providers: { codex: provider }
    }).handle(new Request(`${BASE_URL}/api/sessions/codex:thread-manual/interrupt`, { method: "POST" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ interrupted: true });
    expect(provider.interrupts).toEqual([{
      session: { provider: "codex", sessionId: "thread-manual", turnId: "turn-manual" },
      reason: "session_interrupt"
    }]);
  });

  test("interrupts an issue-linked session turn without cancelling the issue", async () => {
    const database = await openFixtureDatabase();
    const provider = new InterruptCaptureProvider();
    insertProject(database, "demo");
    const issueID = insertIssue(database, "demo", "in_progress", "thread-linked", "turn-linked");
    insertOpenRun(database, issueID);

    const response = await createDefaultRouter({
      database,
      providers: { codex: provider }
    }).handle(new Request(`${BASE_URL}/api/sessions/codex:thread-linked/interrupt`, { method: "POST" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ interrupted: true });
    expect(provider.interrupts).toEqual([{
      session: { provider: "codex", sessionId: "thread-linked", turnId: "turn-linked" },
      reason: "session_interrupt"
    }]);
    expect(issueStatus(database, issueID)).toBe("in_progress");
    expect(latestRun(database, issueID)).toMatchObject({
      ended_at: "",
      exit_reason: "",
      status: "in_progress"
    });
  });

  test("a late interruption acknowledgement and a session reply retain the original Run through PI handoff", async () => {
    const database = await openFixtureDatabase();
    insertProject(database, "demo");
    const issueId = insertIssue(database, "demo", "in_progress", "thread-linked", "turn-linked");
    insertOpenRun(database, issueId);
    const runId = `issue-${issueId}-attempt-1`;
    const interruptedSink = reattachProviderEventSink({ database, issueId, issueRunId: runId, projectId: "demo" });
    let sent = 0;
    const provider: ExecutorProvider = {
      id: "codex", capabilities: ["resume_session", "interrupt"], run: async () => { throw Error("unexpected run"); },
      interrupt: async () => {},
      sendSessionMessage: async (input: SessionMessageInput) => {
        sent++;
        expect(input.prompt).toBe("核验后收尾");
        expect(input.model).toBe("user-model");
        input.onEvent!(terminal("turn-reply", "completed"));
        return { provider: "codex", sessionId: input.sessionId, provider_session_id: input.sessionId, turn_id: "turn-reply" };
      }
    };
    const router = createDefaultRouter({ database, providers: { codex: provider } });
    const post = (path: string, body = {}) => router.handle(new Request(
      `${BASE_URL}/api/sessions/codex:thread-linked/${path}`, { method: "POST", body: JSON.stringify(body) }
    ));
    expect((await post("interrupt")).status).toBe(200);
    interruptedSink.push(terminal("turn-linked", "interrupted"));
    await interruptedSink.flush();
    const attempts = () => database.sqlite.query("select status,provider_turn_id from run_attempts where issue_run_id=? order by sequence").all(runId);
    expect(attempts()).toEqual([{ status: "interrupted", provider_turn_id: "turn-linked" }]);
    const response = await post("messages", { prompt: "核验后收尾", model: "user-model" });
    expect(await response.json()).toMatchObject({ turn_id: "turn-reply", thread_id: "thread-linked", isRunning: false });
    expect(response.status).toBe(201);
    interruptedSink.push(terminal("turn-linked", "interrupted"));
    await interruptedSink.flush();
    expect(sent).toBe(1);
    expect(attempts()).toEqual([
      { status: "interrupted", provider_turn_id: "turn-linked" },
      { status: "succeeded", provider_turn_id: "turn-reply" }
    ]);
    expect(latestRun(database, issueId)).toMatchObject({ status: "succeeded", ended_at: expect.stringMatching(/Z$/) });
    expect(database.sqlite.query("select count(*) as n from issue_events where issue_id=? and type='issue.pi_acceptance_requested.v1'").get(issueId)).toEqual({ n: 1 });
  });

  test("retry endpoint interrupts an issue-linked turn before requeueing it", async () => {
    const database = await openFixtureDatabase();
    const provider = new InterruptCaptureProvider();
    insertProject(database, "demo");
    const issueID = insertIssue(database, "demo", "in_progress", "thread-linked", "turn-linked");
    insertOpenRun(database, issueID);

    const response = await createDefaultRouter({
      database,
      providers: { codex: provider }
    }).handle(new Request(`${BASE_URL}/api/issues/${issueID}/retry`, { method: "POST" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: issueID, status: "todo" });
    expect(provider.interrupts).toEqual([{
      session: { provider: "codex", sessionId: "thread-linked", turnId: "turn-linked" },
      reason: "issue_retry"
    }]);
    expect(issueStatus(database, issueID)).toBe("todo");
    expect(latestRun(database, issueID)).toMatchObject({
      status: "cancelled",
      exit_reason: `superseded_by:xw:run:issue_runs:issue-${issueID}-attempt-2`
    });
  });
});

class InterruptCaptureProvider implements ExecutorProvider {
  readonly id = "codex" as const;
  readonly capabilities = ["interrupt"] as const;
  readonly interrupts: InterruptInput[] = [];

  async run(_input: ProviderRunInput): Promise<never> {
    throw new Error("not implemented");
  }

  async interrupt(input: InterruptInput): Promise<void> {
    this.interrupts.push(input);
  }
}

function insertProject(db: RunnerDatabase, id: string): void {
  db.sqlite.run(
    `insert into projects (id, name, cwd, created_at, updated_at) values (?, ?, ?, ?, ?)`,
    [id, id, `/tmp/${id}`, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
}

function insertIssue(db: RunnerDatabase, projectID: string, status: string, threadID: string, turnID: string): number {
  db.sqlite.run(
    `insert into issues (project_id, title, status, codex_thread_id, codex_turn_id, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
    [projectID, "Linked session interrupt", status, threadID, turnID, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
  const row = db.sqlite.query<{ id: number }, []>("select last_insert_rowid() as id").get();
  if (!row) throw new Error("missing inserted issue id");
  return row.id;
}

function insertOpenRun(db: RunnerDatabase, issueID: number): void {
  db.sqlite.run(
    `insert into issue_runs
      (id, issue_id, attempt, status, provider, provider_session_id, provider_turn_id, started_at, ended_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`issue-${issueID}-attempt-1`, issueID, 1, "in_progress", "codex",
      "thread-linked", "turn-linked", "2026-01-01T00:00:00Z", ""]
  );
}

function issueStatus(db: RunnerDatabase, issueID: number): string {
  return db.sqlite.query<{ status: string }, [number]>(
    "select status from issues where id=?"
  ).get(issueID)?.status ?? "";
}

function latestRun(db: RunnerDatabase, issueID: number): Record<string, unknown> | null {
  return db.sqlite.query<Record<string, unknown>, [number]>(
    "select status, ended_at, exit_reason from issue_runs where issue_id=? order by attempt desc limit 1"
  ).get(issueID) ?? null;
}

function terminal(id: string, status: string) {
  return normalizeCodexEvent({ method: "turn/completed", params: {
    threadId: "thread-linked", turnId: id, turn: { id, status, items: [] }
  } });
}
