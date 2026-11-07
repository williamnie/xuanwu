import { createAppPlan } from "../../app/appPlans.ts";
import { hydrateStoredIssueLogPayload } from "../../db/repositories/issueEvents.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import type { AppFeedUpdates } from "../../app/appFeedUpdates.ts";
import { appRunApprovals, requireAppRun, runIsActive } from "../../app/appRunAccess.ts";
import { projectRunLog, mergeRunEntries } from "../../app/runTimeline.ts";
import { noteRunMessages, undoRunNote, type RunMessageRow } from "../../app/appRunNotes.ts";
import type { AppRunEntry, AppRunTimeline } from "../../app/appContract.ts";
import type { AppContext } from "./appApi.ts";
import type { Router } from "../router.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { transcriptResponse } from "../work/runApi.transcriptResponse.ts";
import { resolveProviderApprovalDecision } from "../work/attentionDecisionService.ts";
import { createBoundedEventStream } from "../boundedEventStream.ts";
import { deviceToken, validDeviceToken } from "./deviceTokens.ts";
import {
  sayToAppRun,
  stopAppRun,
  retractRunMessage,
  startAppRunWorker,
  recoverAppRunMessages,
} from "./appRunService.ts";

const RUN_LOG_ROW_LIMIT = 2000;
/** 一条 Run SSE 连接已经读过的日志行。日志行写入后不再变化，只需要读新行。 */
export type RunLogCursor = { afterId: number; rows: Array<{ id: number; entries: AppRunEntry[] }> };
export const newRunLogCursor = (): RunLogCursor => ({ afterId: 0, rows: [] });

export function readAppRun(
  context: AppContext,
  id: string,
  readFeed = () => projectAppFeed(context.database).page,
  cursor: RunLogCursor = newRunLogCursor(),
): AppRunTimeline {
  const db = context.database;
  // 信息流投影会登记手机可访问的 Run。复用投影后仍需逐次检查当前 Run 的访问期限。
  readFeed();
  const run = requireAppRun(db, id);
  // 日志正文可能在磁盘附件里（读盘 + 解压 + 校验），每次只读游标之后的新行。
  const fresh = db.sqlite
    .query<{ id: number; payload: string; created_at: string }, [number, string, number, number]>(
      `select id,payload,created_at from issue_events where issue_id=? and type='issue.log'
   and json_valid(payload) and json_extract(payload,'$.runtime_evidence_correlation.run_id')=? and id>? order by id desc limit ?`,
    )
    .all(Number(run.work_id.split(":").at(-1)), id, cursor.afterId, RUN_LOG_ROW_LIMIT)
    .reverse();
  for (const row of fresh) {
    cursor.rows.push({
      id: row.id,
      entries: projectRunLog(row.id, row.created_at, JSON.parse(hydrateStoredIssueLogPayload(db, row.payload))),
    });
    cursor.afterId = row.id;
  }
  if (cursor.rows.length > RUN_LOG_ROW_LIMIT) cursor.rows.splice(0, cursor.rows.length - RUN_LOG_ROW_LIMIT);
  const entries = cursor.rows.flatMap((row) => row.entries);
  const transcript = transcriptResponse(
    context,
    new Request(`http://internal/api/runs/${encodeURIComponent(id)}/transcript?limit=200`),
  );
  for (const item of transcript.data as Array<{ id: string; created_at: string; text: string }>)
    entries.push({ id: item.id, at: item.created_at, kind: "agent", text: item.text, state: "completed" });
  for (const row of db.sqlite
    .query<RunMessageRow, [string]>("select * from app_run_messages where run_id=? order by created_at,id")
    .all(id)) {
    const state =
      row.state === "queued"
        ? "queued"
        : row.state === "cancelled"
          ? "cancelled"
          : row.state === "failed"
            ? "failed"
            : row.state === "sending"
              ? "running"
              : "completed";
    entries.push({
      id: row.id,
      at: row.created_at,
      kind: "user",
      text: row.text,
      state,
      retractable: state === "queued",
    });
    entries.push({
      id: `status:${row.id}`,
      at: row.updated_at,
      kind: "system",
      state,
      text:
        state === "queued"
          ? "等它这一步做完再交给它"
          : state === "cancelled"
            ? "已撤回"
            : state === "failed"
              ? `未交付：${row.error}`
              : state === "running"
                ? "正在交给 agent"
                : `${row.mode === "interrupt" ? "已打断 · " : ""}你的话交给了 ${run.provider}`,
    });
  }
  return {
    contract: "app.run_timeline.v1",
    run_id: id,
    title: run.work_title || id,
    provider: run.provider,
    status: run.attempts.at(-1)?.status ?? run.status ?? "unknown",
    active: runIsActive(run),
    closed: ["succeeded", "failed", "cancelled"].includes(run.status ?? ""),
    entries: mergeRunEntries(entries),
    approvals: appRunApprovals(db, run),
  };
}
export function registerAppRunRoutes(router: Router, context: AppContext, updates: AppFeedUpdates) {
  const id = (r: Request) => decodeURIComponent(new URL(r.url).pathname.split("/")[4]!);
  const scope = (r: Request) => {
    projectAppFeed(context.database);
    return requireAppRun(context.database, id(r));
  };
  router.get("/api/app/runs/:id", (r) =>
    json(readAppRun(context, id(r), updates.readCachedPage), { headers: { "cache-control": "no-store" } }),
  );
  router.get("/api/app/runs/:id/events", (r) => runEvents(context, r, id(r), updates));
  router.post("/api/app/runs/:id/continue", async (r) => {
    requireAutonomyUser(r);
    const run = scope(r),
      body = (await parseJsonBody(r)) as Record<string, unknown>;
    if (
      !body ||
      Object.keys(body).some((k) => k !== "text") ||
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 4000
    )
      throw new HttpError(400, "请说说下一件事");
    if (!["succeeded", "failed", "cancelled"].includes(run.status ?? ""))
      throw new HttpError(409, "任务尚未结束，请直接跟 agent 说");
    if (run.provider !== "codex" && run.provider !== "claude") throw new HttpError(409, "此 provider 暂不支持手机派工");
    const summary =
      readAppRun(context, run.id)
        .entries.filter((e) => e.kind === "agent")
        .at(-1)
        ?.text.slice(0, 2000) || run.work_title;
    const plan = context.database
      .transaction(() => {
        const proposal = createAppPlan(context, {
          title: `接着做：${run.work_title}`,
          body: `用户补充：${body.text}\n\n上次 Run：${run.id}\n上次交付摘要：${summary}`,
          project_id: run.project_id,
          provider: run.provider as "codex" | "claude",
          acceptance: "完成用户补充要求，并报告测试和验证结果",
        });
        context.database.sqlite.run("update app_plans set parent_run_id=?,parent_summary=? where proposal_id=?", [
          run.id,
          summary,
          proposal.id,
        ]);
        return proposal;
      })
      .immediate();
    context.bus?.publish({ type: "app.feed_changed" });
    return json({ ok: true, proposal_id: plan.id });
  });
  router.post("/api/app/runs/:id/interrupt", async (r) => {
    requireAutonomyUser(r);
    scope(r);
    await stopAppRun(context, id(r));
    return json({ ok: true });
  });
  router.post("/api/app/runs/:id/say", async (r) => {
    requireAutonomyUser(r);
    scope(r);
    const body = (await parseJsonBody(r)) as Record<string, unknown>;
    if (
      !body ||
      Object.keys(body).some((k) => !["text", "mode"].includes(k)) ||
      typeof body.text !== "string" ||
      typeof body.mode !== "string"
    )
      throw new HttpError(400, "invalid run message");
    return json(await sayToAppRun(context, id(r), body.text, body.mode));
  });
  router.post("/api/app/runs/:id/messages/:message/retract", (r) => {
    requireAutonomyUser(r);
    scope(r);
    retractRunMessage(context, id(r), decodeURIComponent(new URL(r.url).pathname.split("/")[6]!));
    return json({ ok: true });
  });
  router.post("/api/app/runs/:id/leave", (r) => {
    requireAutonomyUser(r);
    scope(r);
    noteRunMessages(context.database, id(r));
    context.bus?.publish({ type: "app.feed_changed" });
    return json({ ok: true });
  });
  router.post("/api/app/notes/:id/undo", (r) => {
    requireAutonomyUser(r);
    undoRunNote(context.database, decodeURIComponent(new URL(r.url).pathname.split("/")[4]!));
    context.bus?.publish({ type: "app.feed_changed" });
    return json({ ok: true });
  });
  router.post("/api/app/runs/:id/approvals/:approval", async (r) => {
    requireAutonomyUser(r);
    const run = scope(r),
      key = decodeURIComponent(new URL(r.url).pathname.split("/")[6]!);
    const card = appRunApprovals(context.database, run).find((c) => c.id === key);
    if (!card) throw new HttpError(404, "approval not available");
    const body = (await parseJsonBody(r)) as Record<string, unknown>;
    if (!body || !["approve", "reject"].includes(String(body.decision))) throw new HttpError(400, "invalid approval");
    if (body.expected_updated_at !== card.updated_at) throw new HttpError(409, "approval changed");
    await resolveProviderApprovalDecision(context, key.slice("approval:".length), String(body.decision), {
      scope: "turn",
    });
    return json({ ok: true });
  });
  recoverAppRunMessages(context);
  if (
    context.database.sqlite
      .query(
        "select 1 from app_run_messages where state='queued' or (state='sent' and noted_at='' and undone_at='') limit 1",
      )
      .get() ||
    context.database.sqlite.query("select 1 from app_run_deferred_outcomes limit 1").get()
  )
    startAppRunWorker(context);
}
function runEvents(context: AppContext, r: Request, id: string, updates: AppFeedUpdates): Response {
  const cursor = newRunLogCursor();
  // 建立 SSE 前完成 Run 范围校验，保留普通 HTTP 错误响应。
  const initial = readAppRun(context, id, updates.readCachedPage, cursor);
  const previous = new Map<string, string>();
  let previousState = "";
  let unsubscribe: (() => void) | undefined;
  const output = createBoundedEventStream({
    signal: r.signal,
    onClose: () => unsubscribe?.(),
  });
  const refresh = (readTimeline: () => AppRunTimeline, heartbeat = false) => {
    if (output.closed) return;
    try {
      const token = deviceToken(r);
      if (token && !validDeviceToken(context.database, token)) {
        output.abort();
        return;
      }
      const timeline = readTimeline();
      for (const entry of timeline.entries) {
        const value = JSON.stringify(entry);
        if (previous.get(entry.id) !== value)
          output.write(`data: ${JSON.stringify({ type: "run.upsert", entry })}\n\n`);
        previous.set(entry.id, value);
      }
      const state = {
        type: "run.state",
        status: timeline.status,
        active: timeline.active,
        closed: timeline.closed,
        approvals: timeline.approvals,
      };
      const value = JSON.stringify(state);
      if (value !== previousState) output.write(`data: ${value}\n\n`);
      previousState = value;
      if (heartbeat) output.write(": heartbeat\n\n");
    } catch {
      output.abort();
    }
  };
  output.write("retry: 2000\n\n");
  refresh(() => initial);
  if (!output.closed) {
    // 任意总线事件（含日志）都可能改变时间线；2 秒心跳兜底总线之外的状态变化。读取是增量的。
    unsubscribe = updates.subscribe((readPage, { heartbeat }) => {
      refresh(() => readAppRun(context, id, readPage, cursor), heartbeat);
    }, { heartbeatMs: 2000, events: "all" });
  }
  return new Response(output.stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
