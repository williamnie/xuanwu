import type { RunnerDatabase } from "../../db/database.ts";
import type { AgentTurn } from "../../db/repositories/agentTurns.ts";
import type { RunDetail, RunAttemptView } from "../../db/repositories/runs.ts";
import { summaryIdentities, turnSummaryMessage, unsummarizedLogSQL } from "../../domain/work/runTurnSummaries.ts";
import { runError } from "./runApi.listResponse.ts";
import { transcriptMessage, optionalPositiveInteger } from "./runApi.transcriptResponse.ts";
import type { RunTranscriptRow } from "./runApi.model.ts";

type Position = { at: string; key: string };
export function turnTranscript(db: RunnerDatabase, run: RunDetail, attempt: RunAttemptView, turns: AgentTurn[], limit: number, before: string | null) {
  let position: Position | undefined;
  let legacyBefore: number | undefined;
  if (before?.startsWith("summary:")) {
    try {
      position = JSON.parse(Buffer.from(before.slice(8), "base64url").toString()) as Position;
      if (typeof position.at !== "string" || typeof position.key !== "string" || !Number.isFinite(Date.parse(position.at))) throw new Error();
    } catch { throw runError(400, "invalid_request", "before_id is invalid"); }
  } else legacyBefore = optionalPositiveInteger(before, "before_id");
  const clauses = ["issue_id=?", "type='issue.log'", "json_valid(payload)",
    "json_extract(payload,'$.raw_method')='item/completed'", "json_extract(payload,'$.payload.item_type')='agentMessage'",
    "length(trim(coalesce(json_extract(payload,'$.text'),'')))>0",
    "json_extract(payload,'$.runtime_evidence_correlation.run_id')=?",
    "json_extract(payload,'$.runtime_evidence_correlation.attempt_id')=?", unsummarizedLogSQL];
  const args: (string | number)[] = [Number(run.work_id.split(":").at(-1)), run.id, attempt.id, summaryIdentities(turns)];
  if (position) {
    clauses.push("(created_at < ? or (created_at = ? and 'log:' || printf('%020d',id) < ?))");
    args.push(position.at, position.at, position.key);
  }
  if (legacyBefore) { clauses.push("id < ?"); args.push(legacyBefore); }
  args.push(limit + 1);
  const logs = db.sqlite.query<RunTranscriptRow, (string | number)[]>(
    `select id,payload,created_at from issue_events where ${clauses.join(" and ")} order by created_at desc,id desc limit ?`
  ).all(...args).map(row => ({ at: row.created_at, key: `log:${String(row.id).padStart(20, "0")}`, message: transcriptMessage(row, attempt.provider_ref.turn_ref ?? "") }));
  const summaries = turns.map(turn => ({ at: turn.ended_at || turn.started_at, key: `turn:${turn.id}`, message: turnSummaryMessage(turn) }));
  const rows = [...logs, ...summaries].filter(row => !position || row.at < position.at || (row.at === position.at && row.key < position.key))
    .sort((a, b) => a.at === b.at ? (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) : (a.at < b.at ? 1 : -1));
  const page = rows.slice(0, limit), last = page.at(-1);
  return { summary_mode: true, data: page.reverse().map(row => row.message),
    nextCursor: rows.length > limit && last ? `summary:${Buffer.from(JSON.stringify({ at: last.at, key: last.key })).toString("base64url")}` : "" };
}
