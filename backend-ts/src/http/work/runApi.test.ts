import { expect, test, describe } from "bun:test";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { slowRunListLogEntry } from "./runApi.ts";
import { createDefaultRouter, createRequestHandler } from "../server.ts";
import { createTestFixture } from "./runApi.testFixture.ts";

const fixture = createTestFixture();
const { BASE_URL, openFixtureDatabase, insertProject, insertIssue, insertRun, PiRunDetailProvider, timestamp, insertTranscriptMessage, AUTH_TOKEN, ControlProvider, audit, jsonRequest, authenticatedJsonRequest, lifecycleEvents, issueStatus } = fixture;

describe("Run HTTP API", () => {
  test("builds a bounded slow-list diagnostic without exposing filter values", () => {
      const request = new Request(
        `${BASE_URL}/api/runs?project_id=private-project&work_id=secret-work&provider=codex&status=failed&page=2&page_size=30`
      );

      expect(slowRunListLogEntry(request, 120, 200)).toBeUndefined();
      const entry = slowRunListLogEntry(request, 1250.44, 200);
      expect(entry).toEqual({
        duration_ms: 1250,
        event: "runner.run_list_slow",
        page: 2,
        page_size: 30,
        project_filter: true,
        provider_filter_count: 1,
        status: 200,
        status_filter_count: 1,
        work_filter: true
      });
      expect(JSON.stringify(entry)).not.toContain("private-project");
      expect(JSON.stringify(entry)).not.toContain("secret-work");
    });

  test("exposes a Pi Run session reference and provider-neutral transcript drill-down", async () => {
      const db = await openFixtureDatabase();
      const provider = new PiRunDetailProvider();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Pi transcript", "failed");
      const runID = insertRun(db, issueID, "failed", {
        endedAt: timestamp(2),
        provider: "pi-coding-agent",
        sessionID: "pi-session-1",
        startedAt: timestamp(1)
      });
      upsertAgentSession(db, {
        issue_id: issueID,
        project_id: "demo",
        provider: "pi-coding-agent",
        provider_session_id: "pi-session-1",
        status: "failed"
      });
      const router = createDefaultRouter({ database: db, providers: { "pi-coding-agent": provider } });

      const runResponse = await router.handle(new Request(`${BASE_URL}/api/runs/${encodeURIComponent(runID)}`));
      const runBody = await runResponse.json() as Record<string, any>;
      const sessionRef = runBody.run.attempts[0].provider_ref.observation_ref;
      const sessionResponse = await router.handle(new Request(
        `${BASE_URL}/api/sessions/${encodeURIComponent(sessionRef)}`
      ));
      const turnsResponse = await router.handle(new Request(
        `${BASE_URL}/api/sessions/${encodeURIComponent(sessionRef)}/turns?items_view=summary&limit=20`
      ));

      expect(runResponse.status).toBe(200);
      expect(runBody.run).toMatchObject({
        provider: "pi-coding-agent",
        attempts: [{
          agent_session_key: "pi-coding-agent:pi-session-1",
          links: { provider_session: expect.stringContaining("pi-coding-agent%3Api-session-1") },
          provider_ref: {
            observation_ref: "pi-coding-agent:pi-session-1",
            provider: "pi-coding-agent",
            session_ref: "pi-session-1"
          }
        }]
      });
      expect(sessionResponse.status).toBe(200);
      expect(await sessionResponse.json()).toMatchObject({
        id: "pi-coding-agent:pi-session-1",
        provider: "pi-coding-agent",
        turns: []
      });
      expect(turnsResponse.status).toBe(200);
      expect(await turnsResponse.json()).toMatchObject({
        data: [{ items: [
          { type: "userMessage" },
          { type: "reasoning" },
          { type: "agentMessage" },
          { type: "custom_tool_call" },
          { type: "custom_tool_call_output" }
        ] }]
      });
    });

  test("returns bounded agent messages for the selected Run Attempt without loading full provider history", async () => {
      const db = await openFixtureDatabase();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Codex transcript", "in_progress");
      const runID = insertRun(db, issueID, "in_progress", {
        provider: "codex",
        sessionID: "thread-transcript",
        startedAt: timestamp(1),
        turnID: "turn-transcript"
      });
      const attemptID = db.sqlite.query<{ attempt_id: string }, [string]>(
        "select attempt_id from run_attempts where run_id=?"
      ).get(runID)?.attempt_id ?? "";
      insertTranscriptMessage(db, issueID, runID, attemptID, 2, "commentary-1", "commentary", "我先检查当前实现。");
      insertTranscriptMessage(db, issueID, runID, attemptID, 3, "final-1", "final_answer", "修复完成。");
      insertTranscriptMessage(db, issueID, runID, `${attemptID}-other`, 4, "other", "commentary", "其他 Attempt");
      const router = createDefaultRouter({ database: db });

      const response = await router.handle(new Request(
        `${BASE_URL}/api/runs/${encodeURIComponent(runID)}/transcript?attempt_id=${encodeURIComponent(attemptID)}&limit=20`
      ));
      const body = await response.json() as Record<string, any>;
      const latestPage = await router.handle(new Request(
        `${BASE_URL}/api/runs/${encodeURIComponent(runID)}/transcript?attempt_id=${encodeURIComponent(attemptID)}&limit=1`
      ));
      const latestBody = await latestPage.json() as Record<string, any>;
      const olderPage = await router.handle(new Request(
        `${BASE_URL}/api/runs/${encodeURIComponent(runID)}/transcript?attempt_id=${encodeURIComponent(attemptID)}&limit=1&before_id=${latestBody.nextCursor}`
      ));

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        data: [
          { id: "commentary-1", phase: "commentary", provider_turn_id: "turn-transcript", text: "我先检查当前实现。", type: "agentMessage" },
          { id: "final-1", phase: "final_answer", provider_turn_id: "turn-transcript", text: "修复完成。", type: "agentMessage" }
        ],
        nextCursor: ""
      });
      expect(JSON.stringify(body)).not.toContain("其他 Attempt");
      expect(latestBody).toMatchObject({ data: [{ id: "final-1" }], nextCursor: expect.any(String) });
      expect(await olderPage.json()).toMatchObject({ data: [{ id: "commentary-1" }], nextCursor: "" });
    });

  test("groups before paging by work ID, counting Runs independently of Attempts", async () => {
    const db = await openFixtureDatabase();
    insertProject(db, "demo");
    insertProject(db, "other");
    const a = insertIssue(db, "demo", "Same title", "done");
    const b = insertIssue(db, "other", "Same title", "failed");
    const c = insertIssue(db, "demo", "Third", "done");
    const first = insertRun(db, a, "in_progress", { startedAt: timestamp(1) });
    const latest = insertRun(db, a, "succeeded", { sequence: 3, startedAt: timestamp(3), endedAt: timestamp(4), provider: "qoder" });
    const other = insertRun(db, b, "failed", { startedAt: timestamp(5), endedAt: timestamp(8) });
    const third = insertRun(db, c, "succeeded", { startedAt: timestamp(6), endedAt: timestamp(8) });
    // 旧 Run 的 Attempt 活动可以比最新 Run 晚，但不能把它选成该组的代表。
    db.sqlite.run(`insert into run_attempts (attempt_id,run_id,issue_run_id,sequence,kind,status,provider,created_at,updated_at)
      values (?, ?, ?, 2, 'recovery','created','codex',?,?)`, [`${first}~attempt:2`, first, `issue-${a}-attempt-1`, timestamp(2), timestamp(9)]);
    const router = createDefaultRouter({ database: db });
    const get = async (query: string) => router.handle(new Request(`${BASE_URL}/api/runs?${query}`));
    const groups = async (query: string) => {
      const response = await get(`view=summary&group_by=work&${query}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await groups("page_size=1")).toMatchObject({ group_by: "work", total: 3, total_pages: 3, items: [{
      id: latest, work_id: `xw:work:issues:${a}`, work_title: "Same title", run_count: 2, sequence: 3, attempt_count: 1, provider: "qoder"
    }] });
    expect(await groups("page_size=1&page=2")).toMatchObject({ items: [{ id: other, work_title: "Same title", run_count: 1 }] });
    expect(await groups("page_size=1&page=3")).toMatchObject({ items: [{ id: third }] });
    expect(await groups("page_size=1&page=4")).toMatchObject({ total: 3, total_pages: 3, items: [] });
    expect(await groups("project_id=demo&provider=qoder&status=succeeded")).toMatchObject({ total: 1, items: [{ id: latest, run_count: 2 }] });
    expect(await groups("status=running")).toMatchObject({ total: 0, total_pages: 0, items: [] });
    expect(await groups("sort=created_at&order=asc&page_size=1")).toMatchObject({ items: [{ id: latest }] });
    const ungrouped = await (await get(`view=summary&work_id=xw:work:issues:${a}`)).json() as { items: Record<string, unknown>[]; total: number };
    expect(ungrouped.total).toBe(2);
    expect(ungrouped.items.map(item => item.id)).toEqual([first, latest]);
    expect(ungrouped.items[0]).not.toHaveProperty("run_count");
    expect((await get("group_by=work")).status).toBe(400);
    expect((await get("view=summary&group_by=title")).status).toBe(400);
  });

  test("lists and details a large Run set with bounded pagination and dimension filters", async () => {
      const db = await openFixtureDatabase();
      insertProject(db, "demo");
      insertProject(db, "other");
      for (let index = 1; index <= 125; index += 1) {
        const issueID = insertIssue(db, "demo", `Work ${String(index).padStart(3, "0")}`, "done");
        insertRun(db, issueID, "succeeded", {
          endedAt: timestamp(index + 200),
          sessionID: `session-${index}`,
          startedAt: timestamp(index),
          turnID: `turn-${index}`
        });
      }
      const otherIssueID = insertIssue(db, "other", "Other Work", "failed");
      insertRun(db, otherIssueID, "failed", { endedAt: timestamp(500), startedAt: timestamp(499) });
      const router = createDefaultRouter({ database: db });

      const response = await router.handle(new Request(
        `${BASE_URL}/api/runs?project_id=demo&provider=codex&status=succeeded&sort=created_at&order=asc&page=3&page_size=50`
      ));
      const body = await response.json() as Record<string, any>;
      const invalidPage = await router.handle(new Request(`${BASE_URL}/api/runs?page_size=101`));
      const list = await (await router.handle(new Request(
        `${BASE_URL}/api/runs?project_id=demo&provider=codex&status=succeeded&sort=created_at&order=asc&page=3&page_size=50&view=summary`
      ))).json() as Record<string, any>;
      expect(list).toEqual({
        ...body, items: body.items.map(({ id, work_id, work_title, project_id, sequence, started_at, ended_at, provider, status, attempt_count }: Record<string, unknown>) => ({
          id, work_id, work_title, project_id, sequence, started_at, ended_at, provider, status, attempt_count
        }))
      });
      const missingProject = await router.handle(new Request(`${BASE_URL}/api/runs?project_id=missing`));
      const runID = String(body.items[0]?.id);
      const workID = String(body.items[0]?.work_id);
      const workFiltered = await router.handle(new Request(
        `${BASE_URL}/api/runs?work_id=${encodeURIComponent(workID)}`
      ));
      const detail = await router.handle(new Request(`${BASE_URL}/api/runs/${encodeURIComponent(runID)}`));
      const detailBody = await detail.json() as Record<string, any>;

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        page: 3,
        page_size: 50,
        total: 125,
        total_pages: 3
      });
      expect(body.items).toHaveLength(25);
      expect(body).not.toHaveProperty("compatibility");
      expect(body.items[0]).not.toHaveProperty("legacy");
      expect(body.items[0]).toMatchObject({
        attempt_count: 1,
        progress: { attempt_status: "succeeded", phase: "succeeded", projection_mode: "list_summary" },
        project_id: "demo",
        provider: "codex",
        status: "succeeded",
        trigger: "initial"
      });
      expect(invalidPage.status).toBe(400);
      expect(await invalidPage.json()).toEqual({ code: "invalid_request", message: "page_size must not exceed 100" });
      expect(missingProject.status).toBe(404);
      expect(workFiltered.status).toBe(200);
      expect(await workFiltered.json()).toMatchObject({ items: [{ id: runID, work_id: workID }], total: 1 });
      expect(detail.status).toBe(200);
      expect(detailBody.run).toMatchObject({
        attempts: [{
          kind: "initial",
          links: { provider_session: expect.stringContaining("/api/sessions/") },
          provider_ref: { session_ref: expect.any(String), turn_ref: expect.any(String) },
          status: "succeeded"
        }],
        cost: { usage: { completeness: "unavailable" } },
        links: {
          evidence: expect.stringContaining("/api/evidence?run_id="),
          lifecycle_audit: expect.stringContaining("run.lifecycle.intent.v1"),
          logs: expect.stringContaining("type=issue.log")
        }
      });
      expect(detailBody.run.progress.projection_mode).toBe("read_through_rebuild");
      expect(detailBody).not.toHaveProperty("compatibility");
      expect(detailBody.run).not.toHaveProperty("legacy");
    });
  test("requires bearer auth and performs idempotent interrupt with audited revisions", async () => {
      const db = await openFixtureDatabase();
      const provider = new ControlProvider();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Interrupt", "in_progress");
      const runID = insertRun(db, issueID, "in_progress", {
        sessionID: "thread-interrupt",
        startedAt: timestamp(1),
        turnID: "turn-interrupt"
      });
      const handle = createRequestHandler(createDefaultRouter({ database: db, providers: { codex: provider } }), AUTH_TOKEN);
      const payload = {
        audit: audit("interrupt-1", "user"),
        expected_attempt_revision: 0,
        expected_revision: 0
      };

      const unauthorized = await handle(jsonRequest(`/api/runs/${encodeURIComponent(runID)}/actions/interrupt`, payload));
      const interrupted = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/interrupt`, payload
      ));
      const replay = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/interrupt`, payload
      ));
      const interruptedBody = await interrupted.json() as Record<string, any>;
      const replayBody = await replay.json() as Record<string, any>;

      expect(unauthorized.status).toBe(401);
      expect(interrupted.status).toBe(200);
      expect(replay.status).toBe(200);
      expect(provider.interrupts).toHaveLength(1);
      expect(interruptedBody).toMatchObject({
        mutation: { action: "interrupt", applied: true, audit_event_id: "interrupt-1", replayed: false },
        run: { progress: { attempt_status: "interrupted" }, revision: 2 }
      });
      expect(replayBody.mutation.replayed).toBe(true);
      expect(lifecycleEvents(db, issueID, "interrupt-1")).toEqual([
        "run.lifecycle.intent.v1",
        "run.lifecycle.outcome.v1"
      ]);
    });

  test("resumes the same provider session once and rejects a stale concurrent command", async () => {
      const db = await openFixtureDatabase();
      const provider = new ControlProvider();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Resume", "in_progress");
      const runID = insertRun(db, issueID, "in_progress", {
        sessionID: "thread-resume",
        startedAt: timestamp(1),
        turnID: "turn-old"
      });
      db.sqlite.run(`update run_attempts set status='succeeded', revision=1, ended_at=?,
        terminal_reason='provider turn completed', terminal_source_ref='fixture:completed', updated_at=?
        where run_id=?`, [timestamp(2), timestamp(2), runID]);
      const handle = createRequestHandler(createDefaultRouter({ database: db, providers: { codex: provider } }), AUTH_TOKEN);
      const payload = {
        audit: audit("resume-1", "supervisor"),
        expected_attempt_revision: 1,
        expected_revision: 0,
        prompt: "Continue from the verified provider state."
      };

      const resumed = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/resume`, payload
      ));
      const replay = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/resume`, payload
      ));
      const stale = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/resume`, {
          ...payload,
          audit: audit("resume-stale", "supervisor")
        }
      ));
      const resumedBody = await resumed.json() as Record<string, any>;
      const staleBody = await stale.json() as Record<string, any>;

      expect(resumed.status).toBe(200);
      expect(replay.status).toBe(200);
      expect(stale.status).toBe(409);
      expect(provider.messages).toEqual([{
        prompt: "Continue from the verified provider state.",
        sessionId: "thread-resume"
      }]);
      expect(resumedBody).toMatchObject({
        mutation: { action: "resume", audit_event_id: "resume-1", replayed: false },
        run: {
          attempt_count: 2,
          attempts: [
            { kind: "initial", status: "succeeded" },
            { kind: "resume", provider_ref: { session_ref: "thread-resume", turn_ref: "turn-resumed" }, status: "running" }
          ],
          progress: { attempt_sequence: 2, attempt_status: "running" },
          revision: 2
        }
      });
      expect(staleBody.code).toBe("run_precondition_failed");
      expect(String(staleBody.message)).toContain("Run revision mismatch");
    });

  test("serializes retry by expected revision and records rejected concurrent requests", async () => {
      const db = await openFixtureDatabase();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Retry", "failed");
      const runID = insertRun(db, issueID, "failed", {
        endedAt: timestamp(2),
        startedAt: timestamp(1)
      });
      const handle = createRequestHandler(createDefaultRouter({ database: db }), AUTH_TOKEN);
      const payload = { audit: audit("retry-1", "user"), expected_revision: 0 };

      const retried = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/retry`, payload
      ));
      const replay = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/retry`, payload
      ));
      const stale = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/retry`, {
          audit: audit("retry-stale", "user"),
          expected_revision: 0
        }
      ));
      const retriedBody = await retried.json() as Record<string, any>;
      const staleBody = await stale.json() as Record<string, any>;

      expect(retried.status).toBe(200);
      expect(replay.status).toBe(200);
      expect(stale.status).toBe(409);
      expect(retriedBody).toMatchObject({
        mutation: { action: "retry", applied: true, operation: "retry", requested_sequence: 2 },
        run: { revision: 1 }
      });
      expect(staleBody).toMatchObject({
        code: "run_precondition_failed",
        mutation: { action: "retry", audit_event_id: "retry-stale", operation: "retry" },
        violations: expect.arrayContaining([
          "Run revision mismatch: expected 0, actual 1",
          "a new Run request is already pending"
        ])
      });
      expect(issueStatus(db, issueID)).toBe("todo");
      expect(lifecycleEvents(db, issueID, "retry-1")).toEqual(["run.lifecycle.run_requested.v1"]);
    });

  test("rejects untrusted actor kinds before writing lifecycle audit", async () => {
      const db = await openFixtureDatabase();
      insertProject(db, "demo");
      const issueID = insertIssue(db, "demo", "Permission", "failed");
      const runID = insertRun(db, issueID, "failed", { endedAt: timestamp(2), startedAt: timestamp(1) });
      const handle = createRequestHandler(createDefaultRouter({ database: db }), AUTH_TOKEN);

      const response = await handle(authenticatedJsonRequest(
        `/api/runs/${encodeURIComponent(runID)}/actions/retry`,
        { audit: audit("llm-gate", "llm"), expected_revision: 0 }
      ));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ code: "invalid_request", message: "audit.actor.kind is invalid" });
      expect(lifecycleEvents(db, issueID, "llm-gate")).toEqual([]);
    });
});
