import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import type { RunnerDatabase } from "../database.ts";
import { runMigrations } from "../migrations.ts";

const databases: Database[] = [];
function fixture(): RunnerDatabase {
  const sqlite = new Database(":memory:");
  databases.push(sqlite);
  runMigrations(sqlite);
  return { sqlite, path: ":memory:", readonly: false, close: () => sqlite.close(),
    transaction: fn => sqlite.transaction(fn) };
}
function row(turnId = "one", overrides = {}) {
  return {
    id: `codex:session:${turnId}`, origin: "core_run" as const, run_id: "run", attempt_id: "attempt", issue_id: 1077,
    provider: "codex", session_id: "session", turn_id: turnId, node_id: "node", cwd: "/repo", branch: "topic",
    status: "running" as const, started_at: "2026-11-15T00:00:00.000Z", ended_at: "", duration_ms: null,
    user_text: "input", final_message: "", commands_json: "[]", files_changed_json: "[]", usage_json: "{}", error: "",
    ...overrides
  };
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

test("agent turns upsert replaces a complete summary by id without duplicating the row", async () => {
  const repo = await import("./agentTurns.ts");
  const db = fixture();
  repo.upsertAgentTurn(db, row());
  const complete = { ...row(), status: "completed" as const, ended_at: "2026-11-15T00:00:01.000Z", duration_ms: 1000,
    final_message: "done", commands_json: '[{"command":"bun test","exit_code":0}]',
    files_changed_json: '[{"path":"a.ts","added":1}]', usage_json: '{"tokens":12}' };
  repo.upsertAgentTurn(db, complete);
  expect(repo.listAgentTurnsByRun(db, "run")).toEqual([complete]);
});

test("agent turns lists filter run and provider/session and order chronologically", async () => {
  const repo = await import("./agentTurns.ts");
  const db = fixture();
  const later = row("later", { started_at: "2026-11-15T00:01:00.000Z" });
  repo.upsertAgentTurn(db, later);
  repo.upsertAgentTurn(db, row());
  repo.upsertAgentTurn(db, row("other", { run_id: "other", session_id: "other" }));
  repo.upsertAgentTurn(db, row("claude", { id: "claude:session:one", provider: "claude", run_id: "other" }));
  expect(repo.listAgentTurnsByRun(db, "run")).toEqual([row(), later]);
  expect(repo.listAgentTurnsBySession(db, "codex", "session")).toEqual([row(), later]);
  expect(repo.getLastAgentTurnBySession(db, "codex", "session")).toEqual(later);
});

test("agent turns empty lookups return empty lists and null", async () => {
  const repo = await import("./agentTurns.ts");
  const db = fixture();
  expect(repo.listAgentTurnsByRun(db, "missing")).toEqual([]);
  expect(repo.listAgentTurnsBySession(db, "codex", "missing")).toEqual([]);
  expect(repo.getLastAgentTurnBySession(db, "codex", "missing")).toBeNull();
});

test("agent turns supports all statuses and desktop rows without Core associations", async () => {
  const repo = await import("./agentTurns.ts");
  const db = fixture();
  for (const status of ["running", "completed", "failed", "interrupted"] as const) {
    const desktop = { ...row(status), origin: "desktop_hook" as const, status,
      run_id: null, attempt_id: null, issue_id: null, error: status === "failed" ? "failure" : "" };
    repo.upsertAgentTurn(db, desktop);
    expect(repo.listAgentTurnsBySession(db, "codex", "session")).toContainEqual(desktop);
  }
});

test("agent turns preserves supplied collision IDs and resolves equal timestamps consistently", async () => {
  const repo = await import("./agentTurns.ts");
  const db = fixture();
  const first = row("same");
  const second = { ...first, id: `${first.id}:seq:2` };
  repo.upsertAgentTurn(db, second);
  repo.upsertAgentTurn(db, first);
  expect(repo.listAgentTurnsBySession(db, "codex", "session")).toEqual([first, second]);
  expect(repo.getLastAgentTurnBySession(db, "codex", "session")).toEqual(second);
});
