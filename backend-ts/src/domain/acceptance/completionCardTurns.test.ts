import { expect, test } from "bun:test";
import { upsertAgentTurn, type AgentTurn } from "../../db/repositories/agentTurns.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { githubWorkAcceptanceProblem } from "../../integrations/github/issueWorkflow.ts";
import { assertCompletionCardIntegrity, buildIssueCompletionCard, type CompletionCard } from "./completionCard.ts";
import { evidenceReuseFixture, reuseReport } from "./evidenceReuseTestSupport.ts";

function turn(card: CompletionCard, cwd: string, overrides: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id: "codex:fixture:one", origin: "core_run", run_id: card.run.id, attempt_id: null,
    issue_id: card.issue.id, provider: "codex", session_id: "fixture", turn_id: "one",
    node_id: "", cwd, branch: "", status: "completed", started_at: card.run.started_at,
    ended_at: card.run.ended_at, duration_ms: 1, user_text: "", final_message: card.final_message,
    commands_json: JSON.stringify(card.commands.items.map(command => ({
      command: command.command, exit_code: command.exit_code, duration_ms: command.duration_ms,
      output_tail: command.output_excerpt
    }))), files_changed_json: "[]", usage_json: "{}", error: "", ...overrides
  };
}

test("same fixture preserves card facts and acceptance with independent turn file operations", async () => {
  const f = await evidenceReuseFixture();
  try {
    f.bindGitHub("repair");
    const before = await f.run([{ command: "/bin/zsh -lc 'bun test'", exit: 0 }], reuseReport("repair"));
    const files = [{ path: "temporary-then-reverted.ts", additions: 3, deletions: 2 }];
    upsertAgentTurn(f.db, turn(before, f.cwd, { files_changed_json: JSON.stringify(files) }));
    const after = await buildIssueCompletionCard(f.db, f.issue.id);
    expect(after).toHaveProperty("turn_files_changed", files);
    expect(after.git.changed_files).toEqual([]);
    // Storage provenance, IDs and observation time change to turn coordinates.
    const facts = (card: CompletionCard) => {
      const { fingerprint, generated_at, commands, ...body } = card;
      const { turn_files_changed, ...original } = body as typeof body & { turn_files_changed?: unknown };
      return { ...original, commands: { ...commands, items: commands.items.map(item => ({
        command: item.command, cwd: item.cwd, duration_ms: item.duration_ms, exit_code: item.exit_code,
        output_excerpt: item.output_excerpt, sequence: item.sequence, status: item.status
      })) } };
    };
    expect(facts(after)).toEqual(facts(before));
    expect(githubWorkAcceptanceProblem(f.db, before)).toBe("");
    expect(githubWorkAcceptanceProblem(f.db, after)).toBe("");
    expect(after.commands.items[0]?.source).toBe("agent_turn");
    expect(() => assertCompletionCardIntegrity(after)).not.toThrow();
    f.db.sqlite.run("delete from issue_events where issue_id=? and type='issue.log'", [f.issue.id]);
    expect((await buildIssueCompletionCard(f.db, f.issue.id)).fingerprint).toBe(after.fingerprint);
  } finally { await f.close(); }
});

test("turn commands and final reply win over conflicting logs, including output tails", async () => {
  const f = await evidenceReuseFixture();
  try {
    f.bindGitHub("repair");
    const before = await f.run([{ command: "bun test", exit: 0 }], reuseReport("repair"));
    upsertAgentTurn(f.db, turn(before, f.cwd, { commands_json: JSON.stringify([
      { command: "bun test", exit_code: 1, duration_ms: 2, output_tail: "last failure line" }
    ]) }));
    recordIssueEvent(f.db, f.issue.id, "issue.log", {
      runtime_evidence_correlation: { issue_run_id: before.run.id }, text: "stale log reply"
    });
    const after = await buildIssueCompletionCard(f.db, f.issue.id);
    expect(after.final_message).toBe(before.final_message);
    // The stored tail replaces the legacy excerpt, so omitted output prefixes are expected.
    expect(after.commands.items).toMatchObject([{ command: "bun test", exit_code: 1,
      output_excerpt: "last failure line", source: "agent_turn", source_run_id: before.run.id }]);
    expect(githubWorkAcceptanceProblem(f.db, after)).toContain("regression_commands");
  } finally { await f.close(); }
});

test("all Run turns preserve repeated commands and use the last available reply", async () => {
  const f = await evidenceReuseFixture();
  try {
    const before = await f.run([{ command: "bun test", exit: 0 }]);
    const files = JSON.stringify([{ path: "repeated.ts", additions: 1, deletions: 2 }]);
    upsertAgentTurn(f.db, turn(before, f.cwd, { final_message: "turn reply", files_changed_json: files }));
    upsertAgentTurn(f.db, turn(before, f.cwd, {
      id: "codex:fixture:two", turn_id: "two", final_message: "", files_changed_json: files
    }));
    const after = await buildIssueCompletionCard(f.db, f.issue.id);
    expect(after.commands.total).toBe(2);
    expect(new Set(after.commands.items.map(command => command.id)).size).toBe(2);
    expect(after.final_message).toBe("turn reply");
    expect(after.turn_files_changed).toEqual([{ path: "repeated.ts", additions: 2, deletions: 4 }]);
  } finally { await f.close(); }
});

test("empty Run turn summaries stay empty even when logs contain commands and replies", async () => {
  const f = await evidenceReuseFixture();
  try {
    const before = await f.run([{ command: "bun test", exit: 0 }]);
    upsertAgentTurn(f.db, turn(before, f.cwd, { commands_json: "[]", final_message: "" }));
    const after = await buildIssueCompletionCard(f.db, f.issue.id);
    expect(after.commands.total).toBe(0);
    expect(after.final_message).toBe("");
    expect(after).toHaveProperty("turn_files_changed", []);
    expect(after.warnings).toContain("No terminal command observations were found for the current Run.");
  } finally { await f.close(); }
});

for (const provider of ["codex", "claude"] as const) {
  test(`${provider} fallback ignores desktop, other Run and other provider turns`, async () => {
    const f = await evidenceReuseFixture();
    try {
      const initial = await f.run([{ command: "bun test", exit: 0 }]);
      f.db.sqlite.run("update issue_runs set provider=? where id=?", [provider, initial.run.id]);
      const before = await buildIssueCompletionCard(f.db, f.issue.id);
      const row = turn(before, f.cwd, { final_message: "must not leak" });
      upsertAgentTurn(f.db, { ...row, id: "desktop", origin: "desktop_hook" });
      upsertAgentTurn(f.db, { ...row, id: "other-run", run_id: "another-run" });
      upsertAgentTurn(f.db, { ...row, id: "claude", provider: "claude" });
      if (provider === "claude") upsertAgentTurn(f.db, row);
      const after = await buildIssueCompletionCard(f.db, f.issue.id);
      expect(after.fingerprint).toBe(before.fingerprint);
      expect(after).not.toHaveProperty("turn_files_changed");
    } finally { await f.close(); }
  });
}

test("an interrupted or missing current turn still recovers commands from the Codex rollout", async () => {
  const { turnNeedsRollout } = await import("./completionCardTurns.ts");
  const row = (turn_id: string, status: AgentTurn["status"]) => ({ turn_id, status }) as AgentTurn;
  const run = (provider_turn_id: string) => ({ provider_turn_id }) as Parameters<typeof turnNeedsRollout>[1];
  expect(turnNeedsRollout([row("t1", "completed"), row("t2", "completed")], run("t2"))).toBe(false);
  expect(turnNeedsRollout([row("t1", "completed"), row("t2", "interrupted")], run("t2"))).toBe(true);
  expect(turnNeedsRollout([row("t1", "completed"), row("t2", "running")], run("t2"))).toBe(true);
  expect(turnNeedsRollout([row("t1", "completed")], run("t2"))).toBe(true);
  expect(turnNeedsRollout([row("t1", "interrupted")], run(""))).toBe(false);
});
