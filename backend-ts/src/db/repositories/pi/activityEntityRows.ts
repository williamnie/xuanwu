import type { RunnerDatabase } from "../../database.ts";
import { getContextBundle, mapContextBundle } from "../contextBundles.ts";
import { getExternalEvent, mapExternalEvent } from "../externalEvents.ts";
import { getAttentionInboxItem, getIntakeRun } from "../intakeRuns.ts";
import { mapItem, mapRun } from "../intakeRunsModel.ts";
import { getImReplyDraft, getSyncOutbox, mapDraft, mapOutbox } from "../imReplyOutbox.ts";
import { getIssue } from "../issues.ts";
import { ISSUE_COLUMNS, mapIssueRow, type IssueRow } from "../issuesModel.ts";
import { getActionProposal, mapActionProposal } from "./actionProposals.ts";
import type { Row } from "../automationsModel.ts";
type Spec = { table: string; columns: string; map: (row: Row) => unknown };
const specs = new Map<Function, Spec>([
  [getContextBundle, { table: "context_bundles", columns: "*", map: mapContextBundle }],
  [getExternalEvent, { table: "external_events", columns: "*", map: mapExternalEvent }],
  [getAttentionInboxItem, { table: "attention_inbox_items", columns: "*", map: mapItem }],
  [getIntakeRun, { table: "intake_runs", columns: "*", map: mapRun }],
  [getImReplyDraft, { table: "im_reply_drafts", columns: "*", map: mapDraft }],
  [getSyncOutbox, { table: "sync_outbox", columns: "*", map: mapOutbox }],
  [getIssue, { table: "issues", columns: ISSUE_COLUMNS, map: (row) => mapIssueRow(row as IssueRow) }],
  [getActionProposal, { table: "pi_action_proposals", columns: "*", map: mapActionProposal }]
]);
export function entitySpec(getter: Function): Spec {
  const spec = specs.get(getter);
  if (!spec) throw new Error("unknown activity entity mapper");
  return spec;
}
export function batchActivityEntities<ID extends string | number, T>(db: RunnerDatabase,
  getter: (db: RunnerDatabase, id: ID) => T | null, ids: ID[]): T[] {
  const { table, columns, map } = entitySpec(getter), rows = new Map<ID, T>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    if (!batch.length) continue;
    for (const raw of db.sqlite.query<Row, ID[]>(`select ${columns} from ${table} where id in (${batch.map(() => "?").join(",")})`).all(...batch)) {
      rows.set(raw.id as ID, map(raw) as T);
    }
  }
  return ids.flatMap((id) => rows.has(id) ? [rows.get(id)!] : []);
}
