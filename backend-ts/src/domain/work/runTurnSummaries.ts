import type { RunnerDatabase } from "../../db/database.ts";
import { listAgentTurnsByRun, type AgentTurn } from "../../db/repositories/agentTurns.ts";
import type { RunDetail } from "../../db/repositories/runs.ts";
import { cleanText, jsonObject, type TurnSummaryReference } from "./timelineModel.ts";
import { bt } from "../../i18n/text.ts";

export function completedRunTurns(db: RunnerDatabase, run: RunDetail, attemptId?: string): AgentTurn[] {
  if (run.provider !== "codex") return [];
  return listAgentTurnsByRun(db, run.legacy.id).filter(turn => turn.origin === "core_run" &&
    turn.provider === "codex" && turn.issue_id === Number(run.work_id.split(":").at(-1)) &&
    turn.status !== "running" && (!attemptId || turn.attempt_id === attemptId));
}

export function turnReference(turn: AgentTurn): TurnSummaryReference {
  return { session_id: turn.session_id, turn_id: turn.turn_id, node_id: turn.node_id, available: true };
}

export function turnSummaryMessage(turn: AgentTurn) {
  return { id: `agent-turn:${turn.id}`, type: "agentMessage", phase: "final_answer",
    provider_turn_id: turn.turn_id, created_at: turn.ended_at || turn.started_at,
    source_event_id: 0, text: turnSummaryText(turn), status: turn.status, turn_summary: turnReference(turn) };
}

export function turnSummaryText(turn: AgentTurn): string {
  const commands = items(turn.commands_json).map(c =>
    bt("b.domain.work.runTurnSummaries.2", { cleanText: cleanText(c.command), value: c.exit_code ?? bt("b.domain.work.runTurnSummaries.1"), value2: typeof c.duration_ms === "number" ? ` · ${c.duration_ms}ms` : "" }));
  const files = items(turn.files_changed_json).map(f => `${cleanText(f.path)} · +${count(f.additions)} −${count(f.deletions)}`);
  return [bt("b.domain.work.runTurnSummaries.7", { value: { completed: bt("b.domain.work.runTurnSummaries.3"), failed: bt("b.domain.work.runTurnSummaries.4"), interrupted: bt("b.domain.work.runTurnSummaries.5"), running: bt("b.domain.work.runTurnSummaries.6") }[turn.status] }), bt("b.domain.work.runTurnSummaries.9", { value: cleanText(turn.user_text) || bt("b.domain.work.runTurnSummaries.8") }),
    bt("b.domain.work.runTurnSummaries.10", { value: cleanText(turn.final_message) || bt("b.domain.work.runTurnSummaries.8") }),
    bt("b.domain.work.runTurnSummaries.12", { value: commands.join("\n") || bt("b.domain.work.runTurnSummaries.11") }),
    bt("b.domain.work.runTurnSummaries.13", { value: files.join("\n") || bt("b.domain.work.runTurnSummaries.11") }),
    ...(turn.error ? [bt("b.domain.work.runTurnSummaries.14", { cleanText: cleanText(turn.error) })] : [])].join("\n\n");
}

export function summarizedLog(payload: string, turns: AgentTurn[]): boolean {
  const body = jsonObject(payload), correlation = jsonObject(body.runtime_evidence_correlation);
  return turns.some(turn => correlation.attempt_id === turn.attempt_id && correlation.provider_turn_id === turn.turn_id &&
    correlation.provider_session_id === turn.session_id);
}

/** Same identity predicate as summarizedLog, usable before SQL pagination. */
export const unsummarizedLogSQL = `not exists (select 1 from json_each(?) summary where
  json_extract(payload,'$.runtime_evidence_correlation.attempt_id')=json_extract(summary.value,'$.attempt_id') and
  json_extract(payload,'$.runtime_evidence_correlation.provider_turn_id')=json_extract(summary.value,'$.turn_id') and
  json_extract(payload,'$.runtime_evidence_correlation.provider_session_id')=json_extract(summary.value,'$.session_id'))`;
export function summaryIdentities(turns: AgentTurn[]): string {
  return JSON.stringify(turns.map(t => ({ attempt_id: t.attempt_id, turn_id: t.turn_id, session_id: t.session_id })));
}
function items(value: string): Record<string, unknown>[] {
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed.map(jsonObject) : []; }
  catch { return []; }
}
const count = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;
