import { createTestFixture } from "./readApi.testFixture.ts";
import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../db/database.ts";
import { AUTOMATION_API_AUTHORITY, registerAutomationRoutes } from "./work/automationApi.ts";
import { COMMAND_CENTER_COMPATIBILITY_POLICY, COMMAND_CENTER_SUMMARY_CONTRACT, registerCommandCenterRoutes } from "./work/commandCenterApi.ts";
import { EVIDENCE_HTTP_COMPATIBILITY_POLICY, registerEvidenceRoutes } from "./work/evidenceApi.ts";
import { registerHandoffRoutes } from "./work/handoffApi.ts";
import { READ_API_ROUTE_REGISTRY } from "./readApi.ts";
import type { ReadApiContext } from "./readApiContext.ts";
import { registerCoreReadRoutes } from "./readApiRoutes.ts";
import { registerRunRoutes, RUN_READ_AUTHORITY, RUN_WRITE_AUTHORITY } from "./work/runApi.ts";
import { createRouter, type Router } from "./router.ts";
import { registerWorkRoutes } from "./work/workApi.ts";
import { registerTrackerEventRoutes } from "./ingress/trackerEventsApi.ts";

import { registerPiMemoryRoutes } from "./pi/piMemoryApi.ts";
import { MEMORY_DIAGNOSTICS_CONTRACT } from "./pi/piMemoryDiagnostics.ts";
import { COMMAND_CENTER_INBOX_CONTRACT } from "./work/commandCenterInbox.ts";

describe("read API route contracts", () => {
  const fixture = createTestFixture();
  test("Issue lists default to bounded arrays with stable pages and optional summaries", async () => {
    const { database, api } = await fixture.readApi();
    const ids = Array.from({ length: 105 }, (_, index) => fixture.addIssue(database, `Issue ${index}`, "triage", {
      description: "full description", source_session_id: "pagination"
    }));
    const first = await api.raw("/api/issues");
    expect(first.headers.get("X-Total-Count")).toBe("105");
    expect(first.headers.get("X-Next-Offset")).toBe("100");
    const page = await first.json() as Array<Record<string, unknown>>;
    expect(page).toHaveLength(100);
    expect(page[0].description).toBe("full description");
    const last = await api.raw("/api/issues?offset=100&view=summary");
    expect(last.headers.get("X-Next-Offset")).toBe("");
    const tail = await last.json() as Array<Record<string, unknown>>;
    expect([...page, ...tail].map(item => item.id)).toEqual(ids);
    expect(tail[0]).not.toHaveProperty("description");
    expect(tail[0]).not.toHaveProperty("latest_run");
    expect(tail[0]).not.toHaveProperty("dependency");
    const filtered = await api.raw("/api/issues?projectId=demo&status=triage&sourceSessionId=codex:pagination&limit=3&offset=2&view=summary");
    expect(filtered.headers.get("X-Total-Count")).toBe("105");
    expect((await filtered.json() as Array<{id: number}>).map(item => item.id)).toEqual(ids.slice(2, 5));
    const empty = await api.raw("/api/issues?status=done");
    expect(empty.headers.get("X-Total-Count")).toBe("0");
    expect(await empty.json()).toEqual([]);
    expect((await api.raw("/api/issues?offset=999")).headers.get("X-Next-Offset")).toBe("");
    for (const query of ["limit=101", "limit=0", "offset=-1", "view=unknown"]) {
      expect((await api.raw(`/api/issues?${query}`)).status).toBe(400);
    }
    expect((await api.get(`/api/issues/${ids[0]}`)).body).toHaveProperty("description", "full description");
  });
  test("rejects unsupported Work source filters before reading the database", async () => {
    const router = createRouter();
    registerWorkRoutes(router, { database: {} as RunnerDatabase });
    for (const path of ["/api/works", "/api/works/board"]) for (const source of ["other", "", "github,manual", "github&source=manual"]) {
      const response = await router.handle(new Request(`http://localhost${path}?source=${source}`));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "invalid_request", message: "source must be github or manual" });
    }
  });

  test("locks memory reads, lifecycle routes and bounded diagnostics", () => {
    expect(captureRoutes(registerPiMemoryRoutes)).toEqual([
      "DELETE /api/pi/memory/:id",
      "GET /api/pi/memory",
      "GET /api/pi/memory/:id/history",
      "GET /api/pi/memory/:id/sources",
      "GET /api/pi/memory/digest",
      "GET /api/pi/memory/digest-card",
      "GET /api/pi/memory/export",
      "GET /api/pi/memory/import/candidates",
      "GET /api/projects/:id/pi/memory-diagnostics",
      "GET /api/projects/:id/pi/memory-reflection",
      "PATCH /api/pi/memory/:id",
      "POST /api/pi/memory",
      "POST /api/pi/memory/:id/approve",
      "POST /api/pi/memory/:id/confirm",
      "POST /api/pi/memory/:id/disable",
      "POST /api/pi/memory/:id/enable",
      "POST /api/pi/memory/:id/forget",
      "POST /api/pi/memory/:id/pin",
      "POST /api/pi/memory/:id/promote",
      "POST /api/pi/memory/:id/reject",
      "POST /api/pi/memory/batch",
      "POST /api/pi/memory/candidates",
      "POST /api/pi/memory/import/candidates/:id/accept",
      "POST /api/pi/memory/import/candidates/:id/ignore",
      "POST /api/pi/memory/import/scan",
      "PUT /api/projects/:id/pi/memory-reflection"
    ]);
    expect(MEMORY_DIAGNOSTICS_CONTRACT).toBe("xw.memory-diagnostics.v1");
  });
  test("GitHub exposes a read-only status separately from explicit sync", () => {
    expect(captureRoutes(registerTrackerEventRoutes)).toEqual([
      "GET /api/integrations/trackers/github/status",
      "POST /api/integrations/trackers/:provider/events",
      "POST /api/integrations/trackers/:provider/poll",
      "POST /api/integrations/trackers/github/sync",
      "PUT /api/integrations/trackers/:provider/links",
      "PUT /api/integrations/trackers/mappings"
    ]);
  });
  test("locks the route registry responsibility boundary", () => {
    expect(READ_API_ROUTE_REGISTRY.map(({ id, responsibility }) => ({ id, responsibility })))
      .toMatchInlineSnapshot(`
        [
          {
            "id": "automations",
            "responsibility": "domain",
          },
          {
            "id": "automation-legacy-redirects",
            "responsibility": "legacy-compatibility",
          },
          {
            "id": "command-center",
            "responsibility": "projection",
          },
          {
            "id": "evidence",
            "responsibility": "domain",
          },
          {
            "id": "event-summaries",
            "responsibility": "projection",
          },
          {
            "id": "core-read",
            "responsibility": "domain",
          },
          {
            "id": "pi-supervisor",
            "responsibility": "domain",
          },
          {
            "id": "pi",
            "responsibility": "domain",
          },
          {
            "id": "runs",
            "responsibility": "domain",
          },
          {
            "id": "sessions",
            "responsibility": "domain",
          },
          {
            "id": "work",
            "responsibility": "domain",
          },
          {
            "id": "frontend-compat",
            "responsibility": "legacy-compatibility",
          },
          {
            "id": "handoffs",
            "responsibility": "domain",
          },
          {
            "id": "legacy-compatibility",
            "responsibility": "projection",
          },
          {
            "id": "usage",
            "responsibility": "projection",
          },
        ]
      `);
  });

  test("locks Command Center read and audited Attention command contracts", () => {
    expect(captureRoutes(registerCommandCenterRoutes)).toEqual([
      "GET /api/command-center/attention/:id",
      "GET /api/command-center/inbox",
      "GET /api/command-center/summary",
      "POST /api/command-center/attention/:id/actions/:action"
    ]);
    expect(COMMAND_CENTER_SUMMARY_CONTRACT).toBe("xw.command-center.summary.v1");
    expect(COMMAND_CENTER_INBOX_CONTRACT).toBe("xw.command-center.inbox.v1");
    expect(COMMAND_CENTER_COMPATIBILITY_POLICY.dual_read).toContain("none");
    expect(COMMAND_CENTER_COMPATIBILITY_POLICY.dual_write).toContain("none");
    expect(COMMAND_CENTER_COMPATIBILITY_POLICY.handoff_read_authority).toBe("issue_events:handoff.*.v1");
    expect(COMMAND_CENTER_COMPATIBILITY_POLICY.work_read_authority).toBe("issues-via-Work-adapter");
  });

  test("locks native Automation methods and single-authority contract", () => {
    expect(captureRoutes(registerAutomationRoutes)).toEqual([
      "GET /api/automations", "GET /api/automations/:id", "GET /api/schedules", "GET /api/schedules/:id",
      "PATCH /api/automations/:id", "PATCH /api/automations/:id/trigger", "PATCH /api/schedules/:id",
      "POST /api/automations", "POST /api/automations/:id/run-now", "POST /api/automations/:id/status",
      "POST /api/schedules/:id/run-now", "POST /api/schedules/:id/status", "POST /api/schedules/issue-once", "POST /api/schedules/recurring"
    ]);
    // Bun 的 toMatchObject 会把匹配器写进被断言的对象，共享常量只能断言副本。
    expect({ ...AUTOMATION_API_AUTHORITY }).toMatchObject({
      definition: "automation_definitions",
      dual_read: "none",
      dual_write: "none",
      runs: "automation_runs",
      final_delete_gate: expect.stringContaining("P11/G7")
    });
  });

  test("locks Evidence method, path, and authority contracts", () => {
    expect(captureRoutes(registerEvidenceRoutes)).toEqual([
      "GET /api/evidence",
      "GET /api/evidence/:id",
      "GET /api/evidence/:id/artifacts/:index",
      "POST /api/issues/:id/evidence/readiness"
    ]);
    expect({ ...EVIDENCE_HTTP_COMPATIBILITY_POLICY }).toMatchObject({
      dual_write: expect.stringContaining("none"),
      fact_authority: expect.stringContaining("originating"),
      read_authority: "issue_events:evidence.recorded.v1"
    });
  });

  test("locks Handoff reads and the audited onboarding delivery write contract", () => {
    expect(captureRoutes(registerHandoffRoutes)).toEqual([
      "GET /api/handoffs",
      "GET /api/handoffs/:id"
    ]);
  });

  test("locks Run method, path, and authority contracts", () => {
    expect(captureRoutes(registerRunRoutes)).toEqual([
      "GET /api/runs",
      "GET /api/runs/:id",
      "GET /api/runs/:id/transcript",
      "GET /api/runs/:id/turns/:turnId/detail",
      "POST /api/runs/:id/actions/:action"
    ]);
    expect(RUN_READ_AUTHORITY).toBe("issue_runs");
    expect(RUN_WRITE_AUTHORITY).toBe("domain-run-command-service-over-issue_runs");
  });

  test("locks core domain method and path contracts", () => {
    expect(captureRoutes(registerCoreReadRoutes)).toMatchInlineSnapshot(`
      [
        "DELETE /api/issues/:id",
        "GET /api/agent-profiles",
        "GET /api/issues",
        "GET /api/issues/:id",
        "GET /api/issues/:id/events",
        "GET /api/issues/:id/runs",
        "GET /api/projects",
        "GET /api/projects/:id",
        "GET /api/projects/path-check",
        "GET /api/system/delivery-effectiveness",
        "PATCH /api/issues/:id",
        "PATCH /api/projects/:id",
        "POST /api/issues",
        "POST /api/issues/:id/cancel",
        "POST /api/issues/:id/comments",
        "POST /api/issues/:id/enqueue",
        "POST /api/issues/:id/human-review-requests",
        "POST /api/issues/:id/human-review-response",
        "POST /api/issues/:id/retry",
        "POST /api/projects",
      ]
    `);
  });

  test("locks Work method and path contracts", () => {
    expect(captureRoutes(registerWorkRoutes)).toMatchInlineSnapshot(`
      [
        "GET /api/works",
        "GET /api/works/:id",
        "GET /api/works/:id/timeline",
        "GET /api/works/board",
        "GET /api/works/summary",
        "PATCH /api/works/:id",
        "POST /api/works",
        "POST /api/works/:id/actions/:action",
        "PUT /api/works/:id/readiness-requirements",
      ]
    `);
  });
});

type RouteRegistrar = (router: Router, context: ReadApiContext) => void;

function captureRoutes(register: RouteRegistrar): string[] {
  const routes: string[] = [];
  const add = (method: string): Router["get"] => (path) => routes.push(`${method} ${path}`);
  const router: Router = {
    delete: add("DELETE"),
    get: add("GET"),
    handle: async () => new Response(),
    patch: add("PATCH"),
    post: add("POST"),
    put: add("PUT")
  };
  register(router, { database: {} as RunnerDatabase });
  return routes.sort();
}
