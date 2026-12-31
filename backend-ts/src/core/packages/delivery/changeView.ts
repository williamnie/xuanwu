import type { Store } from "../../db.ts";
import { type ChangeRow, type Evidence, type Verdict, requestOf } from "./changeRow.ts";
import { originalFacts, type Candidate } from "./changeEvidence.ts";
import { requirementsOf } from "./changeChecks.ts";

export type ReviewState = "reviewing" | "repairing" | "accepted" | "held";

function reviewState(row: ChangeRow, verdict?: Verdict): ReviewState | undefined {
  if (!verdict?.audit) return;
  if (row.phase === "accepted") return "accepted";
  if (row.phase === "blocked" || row.phase === "failed" || row.phase === "stopped") return "held";
  if (["preparing", "editing", "capturing", "unknown"].includes(row.phase)) return "repairing";
  if (["reviewing", "verifying", "checking"].includes(row.phase)) return "reviewing";
}

export function changeView(store: Store, row: ChangeRow) {
  const input = requestOf(row), verdict = row.outcome_json ? JSON.parse(row.outcome_json) as Verdict : undefined;
  const saved = row.candidate_id && store.get<{ snapshot_json: string }>("select snapshot_json from delivery_candidates where candidate_id=?", row.candidate_id);
  const candidate = saved ? JSON.parse(saved.snapshot_json) as Candidate : undefined;
  const evidence = store.all<{ id: number; command: string; exit_code: number | null; observed_at: number }>(
    "select id,command,exit_code,observed_at from delivery_evidence where attempt_id=? and candidate_id=? order by id", row.attempt_id, row.candidate_id);
  return {
    deliveryId: row.delivery_id, rev: row.rev, version: row.version, attemptId: row.attempt_id, phase: row.phase, limit: input.limit, source: input.source,
    reason: row.reason ?? undefined, candidateId: row.candidate_id,
    requirements: requirementsOf(input.task), verdict, reviewState: reviewState(row, verdict),
    issue: input.issue && { ...input.issue, act: input.act }, jobRef: `J${row.job_id}`,
    reconnecting: row.phase === "unknown" && input.target.nodeId !== "local",
    before: originalFacts(store, row),
    candidate,
    evidence: evidence.map(({ id, command, exit_code, observed_at }): Evidence => ({ id, command, exitCode: exit_code, at: observed_at })),
  };
}
