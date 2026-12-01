import { transcriptResponse } from "../work/runTranscript.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { RunDetail } from "../../db/repositories/runs.ts";
import { hydrateStoredIssueLogPayload } from "../../db/repositories/issueEvents.ts";
import { completedRunTurns, summarizedLog, summaryIdentities, turnSummaryMessage, unsummarizedLogSQL } from "../../domain/work/runTurnSummaries.ts";
import { projectRunLog } from "../../app/runTimeline.ts";
import type { AppRunEntry } from "../../app/appContract.ts";
import { readLiveRunEntries } from "../../app/liveRunEntries.ts";
import { bt } from "../../i18n/text.ts";

const RUN_LOG_ROW_LIMIT = 2000;
export type RunLogCursor = { afterId: number; rows: Array<{ id: number; identity: string; entries: AppRunEntry[] }> };
export const newRunLogCursor = (): RunLogCursor => ({ afterId: 0, rows: [] });

export function readRunEntries(db: RunnerDatabase, run: RunDetail, cursor: RunLogCursor): AppRunEntry[] {
  const turns = completedRunTurns(db, run);
  const fresh = db.sqlite.query<{ id: number; payload: string; created_at: string }, (string | number)[]>(
    `select id,payload,created_at from issue_events where issue_id=? and type='issue.log'
    and json_valid(payload) and json_extract(payload,'$.runtime_evidence_correlation.run_id')=? and id>?
    and ${unsummarizedLogSQL} order by id desc limit ?`
  ).all(Number(run.work_id.split(":").at(-1)), run.id, cursor.afterId, summaryIdentities(turns), RUN_LOG_ROW_LIMIT).reverse();
  for (const row of fresh) {
    const payload = JSON.parse(hydrateStoredIssueLogPayload(db, row.payload));
    cursor.rows.push({ id: row.id, identity: JSON.stringify({ runtime_evidence_correlation: payload.runtime_evidence_correlation }),
      entries: projectRunLog(row.id, row.created_at, payload) });
    cursor.afterId = row.id;
  }
  cursor.rows = cursor.rows.filter(row => !summarizedLog(row.identity, turns));
  if (cursor.rows.length > RUN_LOG_ROW_LIMIT) cursor.rows.splice(0, cursor.rows.length - RUN_LOG_ROW_LIMIT);
  const transcript = transcriptResponse({ database: db }, new Request(`http://internal/api/runs/${encodeURIComponent(run.id)}/transcript?limit=200`));
  const messages = (transcript.data as Array<{ id: string; created_at: string; text: string; turn_summary?: unknown }>).filter(item => !item.turn_summary)
    .map(item => ({ id: item.id, at: item.created_at, kind: "agent" as const, text: item.text, state: "completed" as const }));
  return [...cursor.rows.flatMap(row => row.entries), ...messages, ...runCommentEntries(db, run),
    ...(run.provider === "codex" ? readLiveRunEntries(db, run.legacy.id) : []), ...turns.map(turn => {
    const message = turnSummaryMessage(turn);
    return { id: message.id, at: message.created_at, kind: "agent" as const, text: message.text,
      state: turn.status === "failed" ? "failed" as const : "completed" as const, turn_summary: message.turn_summary };
  })];
}

const COMMENT_LIMIT = 200;
const COMMENT_AUTHOR_LABEL = (): Record<string, string> => ({ agent: bt("b.http.app.appRunEntries.1"), system: bt("b.http.app.appRunEntries.2"), user: bt("b.http.app.appRunEntries.3") });

/** 本次 Run 期间写在 Issue 上的评论：只是备注，执行中的会话看不到，单独标明来源。 */
function runCommentEntries(db: RunnerDatabase, run: RunDetail): AppRunEntry[] {
  // issue_events 时间戳只到秒，起点按秒取整，免得开工同一秒写的评论被漏掉。
  const start = Math.floor(Date.parse(run.started_at || run.created_at) / 1000) * 1000;
  const end = run.ended_at ? Date.parse(run.ended_at) : Number.POSITIVE_INFINITY;
  return db.sqlite.query<{ id: number; payload: string; created_at: string }, [number, number]>(
    `select id,payload,created_at from issue_events where issue_id=? and type='issue.comment' and json_valid(payload)
    order by id desc limit ?`
  ).all(Number(run.work_id.split(":").at(-1)), COMMENT_LIMIT).reverse().flatMap((row) => {
    const at = Date.parse(row.created_at);
    if (!(at >= start && at <= end)) return [];
    const payload = JSON.parse(row.payload) as { author?: string; body?: string };
    const body = String(payload.body ?? "").trim();
    if (body === "") return [];
    const label = COMMENT_AUTHOR_LABEL()[String(payload.author)] ?? COMMENT_AUTHOR_LABEL().user;
    return [{ id: `comment:${row.id}`, at: row.created_at, kind: "system" as const, state: "completed" as const, text: bt("b.http.app.appRunEntries.4", { label, body }) }];
  });
}
