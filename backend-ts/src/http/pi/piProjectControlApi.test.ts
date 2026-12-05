import { describe, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { type RunnerDatabase } from "../../db/database.ts";
import { getAgentSession } from "../../db/repositories/agentSessions.ts";
import { listPiActionEvents, listPiActions, listPiConversations, listPiMemoryItems } from "../../db/repositories/pi.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { EventBus } from "../../events/bus.ts";
import { gatePiActionEnvelope } from "../../pi/actions/actionGate.ts";
import { createDefaultRouter } from "../server.ts";
import { apiClient, FIXTURE_TIME, insertIssue, insertProject, insertRow, useTestDatabase } from "../../testing/harness.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";

const openFixtureDatabase = useTestDatabase();
const fauxPi = useFauxPi("pi-control");

describe("Bun project PI control API", () => {



  test("issue-state endpoint returns diagnostics and batch target progress", async () => {
    const database = await managedDemo();
    const weakDone = insertIssue(database, { status: "done", title: "Weak done" });
    const pending = insertIssue(database, { status: "todo", title: "Todo target" });

    const response = await apiClient(createDefaultRouter({ database })).get(
      `/api/projects/demo/pi/issue-state?target_issue_ids=${weakDone},${pending}&target_label=tonight&target_status=done&deadline_at=2026-01-01T23:59:59Z`
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ batch_targets: [expect.objectContaining({ done: 1, label: "tonight", off_track_issue_ids: [pending] })] });
    expect(JSON.stringify(response.body.diagnostics)).not.toContain(`"issue_id":${weakDone}`);
  });



  test("does not expose pause or resume mode endpoints", async () => {
    const api = apiClient(createDefaultRouter({ database: await managedDemo() }));

    expect((await api.post("/api/projects/demo/pi/pause")).status).toBe(404);
    expect((await api.post("/api/projects/demo/pi/resume")).status).toBe(404);
  });





});

/** A database with project "demo" and its PI settings row. */
async function managedDemo(): Promise<RunnerDatabase> {
  const database = await openFixtureDatabase();
  insertProject(database, "demo", { provider_config_json: '{"capabilities":["issue_execution"]}', sort_order: 1 });
  insertRow(database, "project_pi_settings", { project_id: "demo", created_at: FIXTURE_TIME, updated_at: FIXTURE_TIME });
  return database;
}

function runOnce(database: RunnerDatabase, options: Omit<Parameters<typeof createDefaultRouter>[0] & {}, "database"> = {}) {
  return apiClient(createDefaultRouter({ ...options, database })).post("/api/projects/demo/pi/run-once");
}
