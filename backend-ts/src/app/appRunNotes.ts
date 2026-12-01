import type { RunnerDatabase } from "../db/database.ts";
import { getRun } from "../db/repositories/runs.ts";
import type { RunID } from "../domain/run/contracts.ts";
import { executePiMemoryRemember } from "../pi/memory/memoryTools.ts";
import { getPiMemoryItemByKey } from "../db/repositories/pi.ts";
import { applyPiMemoryBatchAction } from "../pi/memory/memoryLifecycle.ts";
import { requireAppRun } from "./appRunAccess.ts";
import { HttpError } from "../http/errors.ts";
import { bt } from "../i18n/text.ts";
export type RunMessageRow = {
  id: string;
  run_id: string;
  text: string;
  mode: string;
  state: string;
  created_at: string;
  updated_at: string;
  error: string;
  noted_at: string;
  memory_id: string;
  undone_at: string;
};
/** Verbatim user notes only. Permanent memory requires an explicit “记住/约定” prefix. */
export function noteRunMessages(db: RunnerDatabase, id: string): void {
  const run = getRun(db, id as RunID);
  if (!run) return;
  const rows = db.sqlite
    .query<
      RunMessageRow,
      [string]
    >("select * from app_run_messages where run_id=? and state='sent' and noted_at='' and undone_at='' order by created_at")
    .all(id);
  for (const row of rows) {
    db.transaction(() => {
      let memoryID = "";
      if (/^(请)?(记住|约定)[：:，,\s]/.test(row.text)) {
        executePiMemoryRemember(
          db,
          { source: "runner_chat", conversationID: `app-run:${id}`, projectID: run.project_id },
          {
            kind: "project_preference",
            content: row.text,
            memory_key: `app.run.${row.id}`,
            scope: "project",
            scope_id: run.project_id,
            user_authorized: true,
          },
        );
        memoryID = getPiMemoryItemByKey(db, "project", run.project_id, `app.run.${row.id}`)?.id ?? "";
      }
      const now = new Date().toISOString();
      db.sqlite.run("insert or ignore into app_messages values(?,?,?,?)", [
        `run-note:${row.id}`,
        "xuanwu",
        bt("b.app.appRunNotes.3", { text: row.text, value: memoryID ? bt("b.app.appRunNotes.1") : bt("b.app.appRunNotes.2") }),
        now,
      ]);
      db.sqlite.run("update app_run_messages set noted_at=?,memory_id=? where id=?", [now, memoryID, row.id]);
    }).immediate();
  }
}
export function undoRunNote(db: RunnerDatabase, id: string): void {
  const row = db.sqlite
    .query<RunMessageRow, [string]>("select * from app_run_messages where id=? and noted_at<>'' and undone_at=''")
    .get(id);
  if (!row) throw new HttpError(404, "note not found");
  requireAppRun(db, row.run_id);
  db.transaction(() => {
    if (row.memory_id && applyPiMemoryBatchAction(db, { action: "disable", ids: [row.memory_id] }).skipped.length)
      throw new HttpError(409, bt("b.app.appRunNotes.4"));
    db.sqlite.run("update app_run_messages set undone_at=? where id=?", [new Date().toISOString(), id]);
    db.sqlite.run("delete from app_messages where id=?", [`run-note:${id}`]);
  }).immediate();
}
