import { expect, test } from "bun:test";
import { projectClaudeSdkMessage, createClaudeSdkStreamState } from "./sdkStream.ts";
import { publicClaudeSessionDetail } from "./sessionHistory.ts";
import { claudeCommandObservation, claudeHookCommandObservation } from "./commandObservation.ts";
import { commandsFromIssueLogs } from "../../domain/acceptance/completionCardCommands.ts";
import { compactLifecycleEvent } from "../../runner/issueLogPersistence.telemetry.ts";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";

const call = { type: "assistant", uuid: "call", message: { content: [
  { type: "tool_use", id: "bash-1", name: "Bash", input: { command: "bun test" } }
] } };
const result = { type: "user", uuid: "result", message: { content: [
  { type: "tool_result", tool_use_id: "bash-1", content: "121 pass, 0 fail" }
] } };

test("Claude Bash survives stream, normal log compaction and acceptance collection", () => {
  const state = createClaudeSdkStreamState();
  projectClaudeSdkMessage(call, state);
  const events = projectClaudeSdkMessage(result, state);
  const compact = compactLifecycleEvent(events[0]!, false, "normal");
  const observations = commandsFromIssueLogs([{
    type: "issue.log", created_at: "2026-11-01T00:00:01Z",
    payload: JSON.stringify({ ...compact, issue_run_id: "run" })
  }] as never, { id: "run", started_at: "2026-11-01T00:00:00Z", ended_at: "2026-11-01T00:00:02Z" } as never);
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({ command: "bun test", exit_code: 0, output_excerpt: "121 pass, 0 fail" });
});

test("history joins results to Bash by ID and leaves unmatched commands running", () => {
  const detail = publicClaudeSessionDetail("session", undefined, [call, result] as unknown as SessionMessage[]);
  expect(detail.turns[0]?.items[0]).toMatchObject({ type: "commandExecution", exitCode: 0, aggregatedOutput: "121 pass, 0 fail" });
  const pending = publicClaudeSessionDetail("session", undefined, [call] as unknown as SessionMessage[]);
  expect(pending.turns[0]?.items[0]).toMatchObject({ status: "running" });
});

test("failure, interrupted and background results never become successful commands", () => {
  expect(claudeCommandObservation({}, { is_error: true }, {}).exitCode).toBeNull();
  expect(claudeCommandObservation({}, { is_error: true }, { exit_code: 2 }).exitCode).toBe(2);
  expect(claudeCommandObservation({}, { is_error: true, content: "Exit code 1\n3 fail" }, {})).toMatchObject({ exitCode: 1, status: "failed" });
  expect(claudeCommandObservation({}, { is_error: true, content: "boom\nExit code 1" }, {}).exitCode).toBeNull();
  expect(claudeCommandObservation({}, { is_error: true, content: "Exit code 0" }, {}).exitCode).toBeNull();
  expect(claudeCommandObservation({}, {}, { interrupted: true }).exitCode).toBeNull();
  expect(claudeCommandObservation({}, {}, { backgroundTaskId: "task" }).exitCode).toBeNull();
});

test("acceptance session exposes Claude tool output instead of an empty result", async () => {
  const { completionSession } = await import("../../domain/acceptance/completionCardSession.ts");
  const detail = publicClaudeSessionDetail("session", undefined, [call, result] as unknown as SessionMessage[]);
  const session = await completionSession(".", { provider_session_id: "session", provider_turn_id: "call" } as never, { summary: detail });
  expect(session.latest_turn_items[0]).toMatchObject({ command: "bun test", exit_code: 0, output_excerpt: "121 pass, 0 fail" });
  expect(session.latest_turn_items[1]).toMatchObject({ output_excerpt: "121 pass, 0 fail" });
});

test("unrelated tool results cannot complete a Bash command", () => {
  const state = createClaudeSdkStreamState();
  projectClaudeSdkMessage(call, state);
  const unrelated = { ...result, message: { content: [{ type: "tool_result", tool_use_id: "read-1", content: "unrelated" }] } };
  expect(projectClaudeSdkMessage(unrelated, state)[0]?.raw?.method).toBe("user");
  expect(projectClaudeSdkMessage(result, state)[0]?.raw?.method).toBe("item/completed");
});

function collectHookCommand(body: Record<string, unknown>) {
  const item = claudeHookCommandObservation(body);
  if (!item) return [];
  const event = { provider: "claude", type: "tool_result", command: String(item.command), status: String(item.status),
    text: String(item.aggregatedOutput), raw: { method: "item/completed", payload: JSON.stringify({ item }) } } as const;
  const compact = compactLifecycleEvent(event as never, false, "normal");
  return commandsFromIssueLogs([{
    type: "issue.log", created_at: "2026-11-02T00:00:01Z",
    payload: JSON.stringify({ ...compact, issue_run_id: "run" })
  }] as never, { id: "run", started_at: "2026-11-02T00:00:00Z", ended_at: "2026-11-02T00:00:02Z" } as never);
}

test("herdr PostToolUse Bash hook reaches acceptance as a passing command (#1018)", () => {
  const observations = collectHookCommand({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_1",
    tool_input: { command: "bun test" }, tool_response: { stdout: "862 pass\n 0 fail", stderr: "", interrupted: false } });
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({ command: "bun test", exit_code: 0, output_excerpt: "862 pass\n 0 fail", status: "completed" });
});

test("herdr PostToolUseFailure keeps the reported Bash exit code", () => {
  const observations = collectHookCommand({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_use_id: "toolu_2",
    tool_input: { command: "bun run lint" }, error: "Error: Exit code 2\nlint failed" });
  expect(observations[0]).toMatchObject({ command: "bun run lint", exit_code: 2, status: "failed" });
});

test("herdr hooks never fabricate exit codes for background, interrupted, unknown or non-Bash results", () => {
  const base = { tool_name: "Bash", tool_use_id: "toolu_3", tool_input: { command: "sleep 99" } };
  expect(claudeHookCommandObservation({ ...base, hook_event_name: "PostToolUse", tool_response: { stdout: "", backgroundTaskId: "bg-1" } })).toBeNull();
  expect(claudeHookCommandObservation({ ...base, hook_event_name: "PostToolUseFailure", error: "Interrupted by user", is_interrupt: true })).toBeNull();
  expect(claudeHookCommandObservation({ ...base, hook_event_name: "PostToolUseFailure", error: "permission denied by hook" })).toBeNull();
  expect(claudeHookCommandObservation({ hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "toolu_4", tool_input: {}, tool_response: {} })).toBeNull();
});
