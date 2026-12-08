import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../database.ts";
import { getIssue, listIssues } from "./issues.ts";
import { createPiActionEvent, createPiDelegation, createProjectPiSettings, deleteProjectPiSettings, getPiAgent, getPiDelegation, getProjectPiSettings, listPiActionEvents, listPiDelegations, listProjectPiSettings, updatePiSupervisor, updatePiDelegation } from "./pi.ts";
import { listProjects } from "./projects.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { insertProject } from "../../runner/interruptTestFixtures.ts";

const openFixtureDatabase = useTestDatabase();

describe("PI runtime repositories", () => {
  test("updates the singleton Supervisor and performs CRUD for project settings", async () => {
    const db = await openFixtureDatabase();
    const updatedAgent = updatePiSupervisor(db, {
      model_id: "gpt-5.4",
      tools_json: "[\"read\"]",
      enabled: 0
    });
    expect(updatedAgent).toMatchObject({ id: "runner-default", model_id: "gpt-5.4", tools_json: "[\"read\"]", enabled: 0 });

    const settings = createProjectPiSettings(db, { project_id: "demo" });
    expect(settings).toMatchObject({ project_id: "demo" });
    expect(listProjectPiSettings(db).map((item) => item.project_id)).toEqual(["demo"]);

    expect(deleteProjectPiSettings(db, "demo")).toBe(true);
    expect(getProjectPiSettings(db, "demo")).toBeNull();
    expect(getPiAgent(db, "runner-default")).not.toBeNull();
  });

  test("filters PI action events by delegation with stable redacted timeline rows", async () => {
    const db = await openFixtureDatabase();
    const first = createPiActionEvent(db, {
      action_id: "action-delegated",
      delegation_id: "delegation-a",
      error: "CODEX_API_KEY=fixture-secret at /Users/secret/log.txt",
      event_type: "execution_error",
      issue_id: 42,
      payload_json: JSON.stringify({
        auth_token: "payload-secret",
        cwd: "/Users/secret/project",
        nested: { api_key: "nested-secret" }
      }),
      project_id: "demo",
      result_json: JSON.stringify({ total_tokens: 5, output_path: "/tmp/secret/out.txt" })
    });
    createPiActionEvent(db, {
      action_id: "action-other",
      delegation_id: "delegation-b",
      event_type: "gate_decision",
      issue_id: 42,
      project_id: "demo"
    });
    const second = createPiActionEvent(db, {
      action_id: "action-delegated",
      delegation_id: "delegation-a",
      event_type: "execution_result",
      issue_id: 42,
      project_id: "demo"
    });

    const events = listPiActionEvents(db, { delegationId: "delegation-a", issueId: 42, projectId: "demo" });
    const payload = JSON.parse(events[0]?.payload_json ?? "{}") as Record<string, unknown>;
    const result = JSON.parse(events[0]?.result_json ?? "{}") as Record<string, unknown>;
    const text = JSON.stringify(events);

    expect(events.map((event) => event.id)).toEqual([first.id, second.id]);
    expect(payload).toMatchObject({
      auth_token: "[redacted]",
      cwd: "[redacted-path]",
      nested: { api_key: "[redacted]" }
    });
    expect(result).toMatchObject({ output_path: "[redacted-path]", total_tokens: 5 });
    expect(events[0]?.error).toContain("CODEX_API_KEY=[redacted]");
    expect(events[0]?.error).toContain("[redacted-path]");
    expect(text).not.toContain("fixture-secret");
    expect(text).not.toContain("payload-secret");
    expect(text).not.toContain("nested-secret");
    expect(text).not.toContain("/Users/secret");
    expect(text).not.toContain("/tmp/secret");
  });

  test("persists delegation envelope fields with explicit defaults", async () => {
    const db = await openFixtureDatabase();
    const delegation = createPiDelegation(db, {
      authorization_json: JSON.stringify({
        allowed_actions: ["issue.enqueue"],
        allowed_mcp_capabilities: ["docs:resource:runbook"],
        allowed_skill_intents: ["xuanwu"],
        audit_source: "user",
        expires_at: "2026-06-04T08:00:00Z",
        forbidden_actions: ["session.steer"],
        mode: "delegated",
        scope: { project_id: "demo" },
        starts_at: "2026-06-03T20:00:00Z"
      }),
      id: "delegation-1",
      project_id: "demo",
      title: "Night window"
    });

    expect(delegation).toMatchObject({
      allowed_actions_json: "[\"issue.enqueue\"]",
      allowed_mcp_capabilities_json: "[\"docs:resource:runbook\"]",
      allowed_skill_intents_json: "[\"xuanwu\"]",
      audit_source: "user",
      expires_at: "2026-06-04T08:00:00Z",
      forbidden_actions_json: "[\"session.steer\"]",
      scope_json: "{\"project_id\":\"demo\"}",
      starts_at: "2026-06-03T20:00:00Z",
      status: "active"
    });
    expect(getPiDelegation(db, "delegation-1")).toMatchObject(delegation);
    expect(listPiDelegations(db, { projectId: "demo" }).map((item) => item.id)).toEqual(["delegation-1"]);

    const updated = updatePiDelegation(db, "delegation-1", {
      allowed_actions_json: ["issue.comment"],
      allowed_mcp_capabilities_json: ["docs:tool:search"],
      allowed_skill_intents_json: ["verification-before-completion"],
      audit_source: "cron",
      scope_json: { issue_id: 224 },
      status: "paused"
    });
    expect(updated).toMatchObject({
      allowed_actions_json: "[\"issue.comment\"]",
      allowed_mcp_capabilities_json: "[\"docs:tool:search\"]",
      allowed_skill_intents_json: "[\"verification-before-completion\"]",
      audit_source: "cron",
      scope_json: "{\"issue_id\":224}",
      status: "paused"
    });
  });

  test("keeps legacy projects and issues readable after PI migration", async () => {
    const db = await openFixtureDatabase();
    insertProject(db, "demo");
    const issueId = insertIssue(db, "demo");

    expect(listProjects(db).map((item) => item.id)).toEqual(["demo"]);
    expect(listIssues(db, { projectId: "demo" }).map((item) => item.id)).toEqual([issueId]);
    expect(getIssue(db, issueId)).toMatchObject({ id: issueId, project_id: "demo", title: "Legacy issue" });
  });
});

function insertIssue(db: RunnerDatabase, projectId: string): number {
  db.sqlite.run(
    `insert into issues (project_id, title, status, created_at, updated_at)
     values (?, ?, ?, ?, ?)`,
    [projectId, "Legacy issue", "todo", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
  const row = db.sqlite.query<{ id: number }, []>("select last_insert_rowid() as id").get();
  if (!row) throw new Error("missing inserted issue id");
  return row.id;
}
