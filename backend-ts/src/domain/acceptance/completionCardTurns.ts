import type { RunnerDatabase } from "../../db/database.ts";
import { listAgentTurnsByRun, type AgentTurn } from "../../db/repositories/agentTurns.ts";
import type { IssueRun } from "../../db/repositories/issues.ts";
import { cleanString, nonNegativeInteger, objectValue } from "../../util/values.ts";
import { commandObservation } from "./completionCardCommands.ts";
import { MAX_CHANGED_FILES, parseJson, type CommandObservation, type CompletionCard } from "./completionCardModel.ts";

/** null selects the legacy reader. An existing empty summary is still authoritative. */
export function completionCardTurns(db: RunnerDatabase, run: IssueRun): AgentTurn[] | null {
  if (run.provider !== "codex") return null;
  const turns = listAgentTurnsByRun(db, run.id).filter(turn =>
    turn.provider === "codex" && turn.origin === "core_run" && turn.issue_id === run.issue_id);
  return turns.length ? turns : null;
}

export function commandsFromTurns(turns: AgentTurn[]): CommandObservation[] {
  return turns.flatMap(turn => jsonItems(turn.commands_json).flatMap((command, index) => {
    // The persisted format has turn-level time/cwd and no provider command item ID.
    const observation = commandObservation({
      type: "commandExecution", id: `${turn.id}:command:${index}`, command: command.command,
      cwd: turn.cwd, exitCode: command.exit_code, durationMs: command.duration_ms,
      aggregatedOutput: command.output_tail
    }, turn.ended_at || turn.started_at, "agent_turn");
    return observation ? [{ ...observation, source_run_id: turn.run_id!, source_event_ref: `agent-turn:${turn.id}` }] : [];
  }));
}

export function filesFromTurns(turns: AgentTurn[]): NonNullable<CompletionCard["turn_files_changed"]> {
  const files = new Map<string, { path: string; additions: number; deletions: number }>();
  for (const turn of turns) {
    for (const change of jsonItems(turn.files_changed_json)) {
      const path = cleanString(change.path);
      if (!path) continue;
      const file = files.get(path) ?? { path, additions: 0, deletions: 0 };
      file.additions += nonNegativeInteger(change.additions);
      file.deletions += nonNegativeInteger(change.deletions);
      files.set(path, file);
    }
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_CHANGED_FILES);
}

function jsonItems(json: string): Record<string, unknown>[] {
  const items = parseJson(json);
  return Array.isArray(items) ? items.map(objectValue) : [];
}
