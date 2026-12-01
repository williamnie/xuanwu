import type { RunnerDatabase } from "../../db/database.ts";
import { getRun } from "../../db/repositories/runs.ts";
import type { IssueRun } from "../../db/repositories/issues.ts";
import type { RunID } from "../run/contracts.ts";
import type { WorkID } from "./contracts.ts";
import { completedRunTurns, summaryIdentities, turnReference, turnSummaryText, unsummarizedLogSQL } from "./runTurnSummaries.ts";
import { timelineNodeID, type WorkTimelineNode } from "./timelineModel.ts";
import { bt } from "../../i18n/text.ts";

export function timelineTurns(db: RunnerDatabase, workID: WorkID, issueID: number, runs: IssueRun[]) {
  const turns = runs.filter(run => run.provider === "codex").flatMap(run => {
    const detail = getRun(db, `xw:run:issue_runs:${run.id}` as RunID);
    return detail ? completedRunTurns(db, detail) : [];
  });
  const hidden = new Set(turns.length ? db.sqlite.query<{ id: number }, [number, string]>(
    `select id from issue_events where issue_id=? and type='issue.log' and json_valid(payload) and not (${unsummarizedLogSQL})`
  ).all(issueID, summaryIdentities(turns)).map(row => row.id) : []);
  const nodes: WorkTimelineNode[] = turns.map(turn => ({
    dedupe_key: `agent-turn:${turn.id}`, id: timelineNodeID("agent_turns", turn.id, "evidence"),
    event_name: "agent.turn_summary.v1", kind: "evidence", occurred_at: turn.ended_at || turn.started_at,
    payload: { run_id: `xw:run:issue_runs:${turn.run_id}`, attempt_id: turn.attempt_id, turn_summary: turnReference(turn) },
    source: { authority: "agent_turns", external_id: turn.id, projection: "summary" }, source_links: [],
    status: turn.status, summary: turnSummaryText(turn), title: bt("b.domain.work.timelineTurns.1"), work_id: workID
  }));
  return { nodes, hidden };
}
