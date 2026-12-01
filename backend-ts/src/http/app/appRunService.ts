import { reconcileCurrentProviderTurn } from "../../runner/providerSessionReconciliation.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import { reconcileProviderOutcome, type ProviderReportedOutcome } from "../../runner/providerOutcome.ts";
import type { ExecutorProviderId } from "../../providers/types.ts";
import type { AppContext } from "./appApi.ts";
import { RUN_LIFECYCLE_EVENT_TYPES } from "../../domain/run/lifecycleStore.ts";
import { getRun } from "../../db/repositories/runs.ts";
import { requireAppRun, runIsActive } from "../../app/appRunAccess.ts";
import { noteRunMessages, type RunMessageRow } from "../../app/appRunNotes.ts";
import { interruptRun, resumeRun } from "../work/runApi.ts";
import { HttpError } from "../errors.ts";
import type { RunID } from "../../domain/run/contracts.ts";
import { bt } from "../../i18n/text.ts";
const locks = new WeakMap<object, Set<string>>();
const workers = new WeakMap<object, ReturnType<typeof setTimeout>>();
function audit(id: string, action: string) {
  return {
    actor: { kind: "user", id: "user:mobile" },
    correlation_id: id,
    event_id: `app-${action}:${id}`,
    occurred_at: new Date().toISOString(),
    reason: `mobile ${action}`,
  };
}
async function control(context: AppContext, id: string, action: "interrupt" | "resume", eventID: string, text = "") {
  const run = requireAppRun(context.database, id),
    attempt = run.attempts.at(-1);
  if (["succeeded", "failed", "cancelled"].includes(run.status ?? ""))
    throw new HttpError(409, bt("b.http.app.appRunService.1"));
  if (!attempt) throw new HttpError(409, "run has no attempt");
  const body = {
    audit: audit(eventID, action),
    expected_revision: run.revision,
    expected_attempt_revision: attempt.revision,
    ...(action === "resume" ? { prompt: text } : {}),
  };
  const result = await (action === "interrupt"
    ? interruptRun(context, run, body)
    : resumeRun(context, run, body, { observe: true }));
  if (result instanceof Response)
    throw new HttpError(
      result.status === 202 ? 409 : result.status,
      "run control pending or rejected; refresh before retrying",
    );
  context.bus?.publish({ type: "app.feed_changed" });
}
export async function stopAppRun(context: AppContext, id: string) {
  await withLock(context, id, () => control(context, id, "interrupt", crypto.randomUUID()));
}
async function withLock<T>(context: AppContext, id: string, fn: () => Promise<T>): Promise<T> {
  let set = locks.get(context.database);
  if (!set) {
    set = new Set();
    locks.set(context.database, set);
  }
  if (set.has(id)) throw new HttpError(409, "run is handling another message");
  set.add(id);
  try {
    return await fn();
  } finally {
    set.delete(id);
  }
}
export async function sayToAppRun(context: AppContext, id: string, text: string, mode: string) {
  if (!text.trim() || text.length > 4000 || !["after_step", "interrupt"].includes(mode))
    throw new HttpError(400, "invalid run message");
  return withLock(context, id, async () => {
    const run = requireAppRun(context.database, id),
      messageID = crypto.randomUUID(),
      now = new Date().toISOString();
    if (["succeeded", "failed", "cancelled"].includes(run.status ?? ""))
      throw new HttpError(409, bt("b.http.app.appRunService.1"));
    context.database.sqlite.run(
      "insert into app_run_messages(id,run_id,text,mode,state,created_at,updated_at) values(?,?,?,?,?,?,?)",
      [messageID, id, text.trim(), mode, "queued", now, now],
    );
    if (mode === "interrupt" && runIsActive(run)) {
      try {
        await control(context, id, "interrupt", messageID);
      } catch (error) {
        failMessage(context, messageID, error);
        throw error;
      }
    }
    if (mode === "interrupt" || !runIsActive(run)) await deliver(context, messageID);
    startAppRunWorker(context);
    context.bus?.publish({ type: "app.feed_changed" });
    return { id: messageID };
  });
}
function failMessage(context: AppContext, id: string, error: unknown) {
  context.database.sqlite.run("update app_run_messages set state='failed',error=?,updated_at=? where id=?", [
    error instanceof Error ? error.message : "delivery failed",
    new Date().toISOString(),
    id,
  ]);
}
async function deliver(context: AppContext, id: string) {
  const db = context.database;
  const row = db.sqlite.query<RunMessageRow, [string]>("select * from app_run_messages where id=?").get(id);
  if (!row || row.state !== "queued") return;
  const claimed = db.sqlite.run(
    "update app_run_messages set state='sending',updated_at=? where id=? and state='queued'",
    [new Date().toISOString(), id],
  );
  if (!claimed.changes) return;
  try {
    await control(context, row.run_id, "resume", id, row.text);
    db.sqlite.run("update app_run_messages set state='sent',updated_at=? where id=?", [new Date().toISOString(), id]);
  } catch (error) {
    failMessage(context, id, error);
    throw error;
  }
}
export function retractRunMessage(context: AppContext, runID: string, id: string) {
  requireAppRun(context.database, runID);
  const result = context.database.sqlite.run(
    "update app_run_messages set state='cancelled',updated_at=? where id=? and run_id=? and state='queued'",
    [new Date().toISOString(), id, runID],
  );
  if (!result.changes) throw new HttpError(409, "message already delivered or unavailable");
}
export async function drainAppRunQueue(context: AppContext): Promise<boolean> {
  const rows = context.database.sqlite
    .query<
      RunMessageRow,
      []
    >("select * from app_run_messages where state='queued' or (state='sent' and noted_at='' and undone_at='') order by created_at,rowid")
    .all();
  for (const row of rows) {
    let run = getRun(context.database, row.run_id as RunID);
    if (!run) continue;
    if (runIsActive(run)) {
      try {
        await reconcileCurrentProviderTurn({
          database: context.database,
          bus: context.bus,
          issueID: Number(run.work_id.split(":").at(-1)),
          provider: providersForProjectID(context.database, context.providers, run.project_id)?.[
            run.provider as ExecutorProviderId
          ],
        });
      } catch {
        // A transient provider read failure must not abandon the durable queue.
        continue;
      }
      run = getRun(context.database, row.run_id as RunID)!;
      if (runIsActive(run)) continue;
    }
    if (row.state === "sent") noteRunMessages(context.database, row.run_id);
    else {
      try {
        await withLock(context, row.run_id, () => deliver(context, row.id));
      } catch {
        /* failure is persisted, never silently resend */
      }
    }
  }
  for (const deferred of context.database.sqlite
    .query<
      { run_id: string; provider: ExecutorProviderId; turn_id: string; outcome: string },
      []
    >("select * from app_run_deferred_outcomes")
    .all()) {
    const run = getRun(context.database, deferred.run_id as RunID);
    if (!run) {
      context.database.sqlite.run("delete from app_run_deferred_outcomes where run_id=?", [deferred.run_id]);
      continue;
    }
    if (
      context.database.sqlite
        .query("select 1 from app_run_messages where run_id=? and state in ('queued','sending') limit 1")
        .get(run.id)
    )
      continue;
    await reconcileProviderOutcome({
      database: context.database,
      bus: context.bus,
      issueID: Number(run.work_id.split(":").at(-1)),
      issueRunID: run.legacy.id,
      providerID: deferred.provider,
      providerTurnID: deferred.turn_id,
      reportedOutcome: JSON.parse(deferred.outcome) as ProviderReportedOutcome,
    });
    context.database.sqlite.run("delete from app_run_deferred_outcomes where run_id=? and turn_id=?", [
      deferred.run_id,
      deferred.turn_id,
    ]);
  }
  return (
    !!context.database.sqlite
      .query(
        "select 1 from app_run_messages where state='queued' or (state='sent' and noted_at='' and undone_at='') limit 1",
      )
      .get() || !!context.database.sqlite.query("select 1 from app_run_deferred_outcomes limit 1").get()
  );
}
export function startAppRunWorker(context: AppContext): void {
  if (workers.has(context.database)) return;
  const timer = setTimeout(async () => {
    let pending = false;
    try {
      pending = await drainAppRunQueue(context);
    } catch {
      /* DB closed: stop; durable queue is picked up at next startup. */
    } finally {
      workers.delete(context.database);
    }
    if (pending) startAppRunWorker(context);
  }, 1000);
  timer.unref();
  workers.set(context.database, timer);
}

/** On startup, never resend a message whose provider result was lost during a crash. */
export function recoverAppRunMessages(context: AppContext): void {
  const db = context.database;
  for (const row of db.sqlite.query<RunMessageRow, []>("select * from app_run_messages where state='sending'").all()) {
    const outcome = db.sqlite
      .query<
        { outcome: string },
        [string, string]
      >("select json_extract(payload,'$.outcome') outcome from issue_events where type=? and json_valid(payload) and json_extract(payload,'$.event_id')=? order by id desc limit 1")
      .get(RUN_LIFECYCLE_EVENT_TYPES.outcome, `app-resume:${row.id}`);
    if (outcome?.outcome === "provider_started")
      db.sqlite.run("update app_run_messages set state='sent',updated_at=? where id=?", [
        new Date().toISOString(),
        row.id,
      ]);
    else failMessage(context, row.id, new Error(bt("b.http.app.appRunService.2")));
  }
}
