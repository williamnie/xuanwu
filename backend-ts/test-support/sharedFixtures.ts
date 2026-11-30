import type { RunnerDatabase } from "../src/db/database.ts";
import type { ExecutorProvider } from "../src/providers/types.ts";
import type { Project } from "../src/db/repositories/projects.ts";
import { getProject } from "../src/db/repositories/projects.ts";
import { listPiActionEvents } from "../src/db/repositories/pi.ts";
import { expect } from "bun:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { join, dirname } from "node:path";

export function insertProject(db: RunnerDatabase, id: string): void {
  db.sqlite.run(
    `insert into projects (id, name, cwd, sort_order, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?)`,
    [id, id, `/tmp/${id}`, 1, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
}

export function createProjectHoldsTable(db: RunnerDatabase): void {
  db.sqlite.run(`create table if not exists project_holds (
    project_id text primary key,
    reason text not null,
    message text not null,
    hold_since text not null,
    next_check_at text not null default '',
    last_check_at text not null default '',
    last_check_error text not null default '',
    updated_at text not null
  )`);
}

export function insertIssue(db: RunnerDatabase, id: number, title: string): void {
  db.sqlite.run("insert or ignore into projects (id, name, cwd, created_at, updated_at) values (?, ?, ?, ?, ?)", [
    "demo", "Demo", `/tmp/demo-${id}`, "2026-06-18T00:00:00Z", "2026-06-18T00:00:00Z"
  ]);
  db.sqlite.run(
    "insert into issues (id, project_id, title, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    [id, "demo", title, "todo", "2026-06-18T00:00:00Z", "2026-06-18T00:00:00Z"]
  );
}

export function fakeCodexProvider(stop: () => Promise<void>): ExecutorProvider {
  return {
    capabilities: ["issue_execution"],
    id: "codex",
    run: async () => ({ runId: "codex:fake" }),
    stop
  };
}

export function seedProject(database: RunnerDatabase, id: string): void {
  database.sqlite.run("insert into projects (id, name, cwd, auto_run, created_at, updated_at) values (?, ?, ?, ?, ?, ?)", [
    id, id, `/tmp/${id}-${crypto.randomUUID()}`, 0, "2026-07-18T00:00:00.000Z", "2026-07-18T00:00:00.000Z"
  ]);
}

export function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status
  });
}

export function mustGetProject(db: RunnerDatabase, id: string): Project {
  const project = getProject(db, id);
  if (!project) throw new Error("missing project");
  return project;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

export function auditPayloads(db: RunnerDatabase, conversationId: string): Array<Record<string, any>> {
  return listPiActionEvents(db, { conversationId })
    .filter((event) => event.event_type === "tool_call_audit")
    .map((event) => JSON.parse(event.payload_json) as Record<string, any>);
}

export function rowCount(db: RunnerDatabase, table: string): number {
  return db.sqlite.query<{ count: number }, []>(`select count(*) as count from ${table}`).get()?.count ?? 0;
}

export async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

export async function run(tool: ToolDefinition | undefined, params: Record<string, unknown>) {
  if (!tool) throw new Error("tool missing");
  return await tool.execute("call", params as never, undefined, undefined, {} as never) as { details: any };
}

export function envMap(values: Record<string, string>): (key: string) => string | undefined {
  return (key) => values[key];
}

export function localSettingsPath(database: RunnerDatabase): string {
  return join(dirname(database.path), "runner-settings.local.json");
}

export function statusOfIssue(db: RunnerDatabase, issueID: number): string {
  return db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(issueID)?.status ?? "";
}

export function fetchStub(handler: (request: Request) => Response | Promise<Response> = () => jsonResponse({ ok: true })): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    return await handler(request);
  }) as typeof fetch;
}
