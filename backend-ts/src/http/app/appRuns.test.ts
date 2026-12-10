import { createPiApprovalRequest } from "../../db/repositories/pi/approvalRequests.ts";
import { normalizeCodexEvent } from "../../providers/codex/events.ts";
import { reattachProviderEventSink } from "../../runner/providerRuntimeEvents.ts";
import { resumeRun } from "../work/runApi.ts";
import { expect, test } from "bun:test";
import { createTestFixture } from "../work/runApi.testFixture.ts";
import { EventBus } from "../../events/bus.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes, type AppContext } from "./appApi.ts";
import { createRequestHandler } from "../server.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { rememberAppRun } from "../../app/appRunAccess.ts";
import { getRun } from "../../db/repositories/runs.ts";
import type { RunID } from "../../domain/run/contracts.ts";
import {
  drainAppRunQueue,
  recoverAppRunMessages,
  sayToAppRun,
  stopAppRun,
  retractRunMessage,
} from "./appRunService.ts";
import { readAppRun } from "./appRunApi.ts";
import { noteRunMessages, undoRunNote } from "../../app/appRunNotes.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { pushOrigin } from "../../app/appPush.ts";
const fixture = createTestFixture();
async function setup() {
  const db = await fixture.openFixtureDatabase();
  fixture.insertProject(db, "mobile");
  const issue = fixture.insertIssue(db, "mobile", "修导出按钮", "in_progress");
  const id = fixture.insertRun(db, issue, "in_progress", {
    startedAt: new Date().toISOString(),
    sessionID: "same-thread",
    turnID: "turn-1",
  });
  const provider = new fixture.ControlProvider();
  const context: AppContext = { database: db, bus: new EventBus(), providers: { codex: provider } };
  const router = createRouter();
  registerAppRoutes(router, context);
  const handle = createRequestHandler(router, "master", { database: db });
  const token = createDeviceToken(db, "test").token;
  const request = (path: string, body?: unknown) =>
    handle(
      new Request(`http://localhost${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { db, issue, id, provider, context, request };
}
test("app run scope, device token boundary, contract, and no retry endpoint", async () => {
  const f = await setup(),
    base = `/api/app/runs/${encodeURIComponent(f.id)}`;
  const response = await f.request(base);
  expect(response.status).toBe(200);
  expect(checkAppContract("app.run_timeline.v1", await response.json())).toEqual([]);
  const hiddenIssue = fixture.insertIssue(f.db, "mobile", "archived", "done");
  const hidden = fixture.insertRun(f.db, hiddenIssue, "succeeded", {
    startedAt: fixture.timestamp(0),
    endedAt: fixture.timestamp(1),
  });
  expect((await f.request(`/api/app/runs/${encodeURIComponent(hidden)}`)).status).toBe(404);
  expect((await f.request(base + "/retry", {})).status).toBe(404);
  expect((await f.request(`/api/runs/${encodeURIComponent(f.id)}/actions/resume`, {})).status).toBe(403);
  expect((await f.request(base + "/say", { text: "hello", mode: "retry" })).status).toBe(400);
  const abort = new AbortController();
  const router = createRouter();
  registerAppRoutes(router, f.context);
  const stream = await router.handle(new Request(`http://localhost${base}/events`, { signal: abort.signal }));
  const reader = stream.body!.getReader();
  let text = "";
  while (!text.includes("run.state")) text += new TextDecoder().decode((await reader.read()).value);
  expect(text).toContain('"active":true');
  abort.abort();
  await reader.cancel();
});
test("interrupt resumes same provider session; after_step queues, retracts and delivers once on turn boundary", async () => {
  const f = await setup();
  rememberAppRun(f.db, f.id);
  await sayToAppRun(f.context, f.id, "改成先加测试", "interrupt");
  expect(f.provider.interrupts).toHaveLength(1);
  expect(f.provider.messages).toHaveLength(1);
  expect(f.provider.messages[0]?.sessionId).toBe("same-thread");
  expect(getRun(f.db, f.id as RunID)?.attempts).toHaveLength(2);
  const cancelled = await sayToAppRun(f.context, f.id, "不要发送", "after_step");
  retractRunMessage(f.context, f.id, cancelled.id);
  const queued = await sayToAppRun(f.context, f.id, "然后补文档", "after_step");
  await drainAppRunQueue(f.context);
  expect(f.provider.messages).toHaveLength(1);
  expect(readAppRun(f.context, f.id).entries.find((e) => e.id === queued.id)?.retractable).toBe(true);
  await stopAppRun(f.context, f.id);
  await drainAppRunQueue(f.context);
  await drainAppRunQueue(f.context);
  expect(f.provider.messages.map((m) => m.prompt)).toEqual(["改成先加测试", "然后补文档"]);
  expect(() => retractRunMessage(f.context, f.id, queued.id)).toThrow();
  expect(readAppRun(f.context, f.id).entries.find((e) => e.id === cancelled.id)?.state).toBe("cancelled");
});
test("explicit user agreement uses shared memory, undo disables it; interrupted delivery is never resent", async () => {
  const f = await setup();
  rememberAppRun(f.db, f.id);
  const sent = await sayToAppRun(f.context, f.id, "记住：这个项目以后先加测试", "interrupt");
  noteRunMessages(f.db, f.id);
  const row = f.db.sqlite
    .query<{ memory_id: string }, [string]>("select memory_id from app_run_messages where id=?")
    .get(sent.id)!;
  expect(row.memory_id).not.toBe("");
  undoRunNote(f.db, sent.id);
  expect(
    f.db.sqlite
      .query<{ disabled: number }, [string]>("select disabled from pi_memory_items where id=?")
      .get(row.memory_id)?.disabled,
  ).toBe(1);
  const queued = await sayToAppRun(f.context, f.id, "结果未知", "after_step");
  f.db.sqlite.run("update app_run_messages set state='sending' where id=?", [queued.id]);
  recoverAppRunMessages(f.context);
  await drainAppRunQueue(f.context);
  expect(f.provider.messages).toHaveLength(1);
  expect(readAppRun(f.context, f.id).entries.find((e) => e.id === queued.id)?.state).toBe("failed");
});

test("natural turn completion delivers pending text before Run closure; retract releases deferred completion", async () => {
  const f = await setup();
  rememberAppRun(f.db, f.id);
  const pending = await sayToAppRun(f.context, f.id, "测试做完再补文档", "after_step");
  const sink = reattachProviderEventSink({
    database: f.db,
    issueId: f.issue,
    issueRunId: f.id.replace("xw:run:issue_runs:", ""),
    projectId: "mobile",
  });
  sink.push(
    normalizeCodexEvent({
      method: "turn/completed",
      params: { threadId: "same-thread", turn: { id: "turn-1", status: "completed" } },
    }),
  );
  await sink.flush();
  expect(getRun(f.db, f.id as RunID)?.attempts.at(-1)?.status).toBe("succeeded");
  await drainAppRunQueue(f.context);
  expect(f.provider.messages[0]?.prompt).toBe("测试做完再补文档");
  expect(f.db.sqlite.query("select state from app_run_messages where id=?").get(pending.id)).toEqual({ state: "sent" });
  const cancelled = await sayToAppRun(f.context, f.id, "撤回这句话", "after_step");
  f.provider.messages[0]?.onEvent?.(
    normalizeCodexEvent({
      method: "turn/completed",
      params: { threadId: "same-thread", turn: { id: "turn-resumed", status: "completed" } },
    }),
  );
  // The shared persistence queue flushes asynchronously after provider callbacks.
  await new Promise((r) => setTimeout(r, 30));
  retractRunMessage(f.context, f.id, cancelled.id);
  await drainAppRunQueue(f.context);
  expect(f.provider.messages).toHaveLength(1);
  expect(getRun(f.db, f.id as RunID)?.status).toBe("succeeded");
});
test("interrupted recovery can replay its original audit without starting twice", async () => {
  const f = await setup();
  rememberAppRun(f.db, f.id);
  await stopAppRun(f.context, f.id);
  const run = getRun(f.db, f.id as RunID)!;
  const body = {
    audit: fixture.audit("recovery-replay", "user"),
    expected_revision: run.revision,
    expected_attempt_revision: run.attempts.at(-1)!.revision,
    prompt: "continue",
  };
  await resumeRun(f.context, run, body);
  await resumeRun(f.context, getRun(f.db, f.id as RunID)!, body);
  expect(f.provider.messages).toHaveLength(1);
});

test("run approvals are scoped to this run and only allow one turn", async () => {
  const f = await setup(),
    base = `/api/app/runs/${encodeURIComponent(f.id)}`;
  createPiApprovalRequest(f.db, {
    approval_id: "own",
    issue_id: f.issue,
    run_id: f.id,
    provider: "codex",
    session_id: "same-thread",
    status: "pending",
    request_summary: "Allow command?",
  });
  createPiApprovalRequest(f.db, {
    approval_id: "other",
    issue_id: f.issue,
    run_id: "other-run",
    provider: "codex",
    status: "pending",
  });
  const timeline = (await (await f.request(base)).json()) as import("../../app/appContract.ts").AppRunTimeline;
  expect(timeline.approvals.map((c: { id: string }) => c.id)).toEqual(["approval:own"]);
  expect((await f.request(base + "/approvals/approval%3Aother", { decision: "approve" })).status).toBe(404);
  expect(
    (
      await f.request(base + "/approvals/approval%3Aown", {
        decision: "approve_always",
        expected_updated_at: timeline.approvals[0].updated_at,
      })
    ).status,
  ).toBe(400);
  expect(
    (await f.request(base + "/approvals/approval%3Aown", { decision: "approve", expected_updated_at: "old" })).status,
  ).toBe(409);
});
test("pending permission requests of live runs surface as feed cards and resolve for one turn", async () => {
  const f = await setup();
  const resolved: Array<{ id: string; decision: string; scope?: string }> = [];
  Object.assign(f.provider, {
    async resolveApproval(id: string, decision: { decision: string; scope?: string }) { resolved.push({ id, ...decision }); },
  });
  createPiApprovalRequest(f.db, {
    approval_id: "live", issue_id: f.issue, run_id: f.id, provider: "codex", status: "pending", request_type: "command",
    raw_payload_json: { method: "item/commandExecution/requestApproval", params: { command: "git push origin main", reason: "需要推送分支" } },
  });
  const doneIssue = fixture.insertIssue(f.db, "mobile", "旧任务", "done");
  const doneRun = fixture.insertRun(f.db, doneIssue, "succeeded", { startedAt: fixture.timestamp(0), endedAt: fixture.timestamp(1) });
  createPiApprovalRequest(f.db, { approval_id: "stale", issue_id: doneIssue, run_id: doneRun, provider: "codex", status: "pending" });
  const page = (await (await f.request("/api/app/feed")).json()) as import("../../app/appContract.ts").AppFeedPage;
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
  const cards = page.items.flatMap((item) => (item.type === "card" ? [item.card] : []));
  expect(cards.filter((c) => c.id.startsWith("approval:")).map((c) => c.id)).toEqual(["approval:live"]);
  const card = cards.find((c) => c.id === "approval:live")!;
  expect(card).toMatchObject({
    kind: "decide", tone: "problem", subject_ref: { type: "run" }, headline: "codex 想执行一条命令",
    body: "git push origin main", source: "修导出按钮", facts: [{ label: "原因", value: "需要推送分支" }],
    primary: { decision: "approve" }, secondary: [{ decision: "reject" }],
  });
  // Codex waits forever, so no countdown; Claude denies on its own after 5 minutes.
  expect(card.expires_at).toBeUndefined();
  expect(page.status.waiting).toBeGreaterThanOrEqual(1);
  expect(pushOrigin(f.db, card)).toEqual({ group: `run:${card.subject_ref.id}`, urgent: false });
  const decide = (decision: string) =>
    f.request("/api/app/cards/approval%3Alive/decision", { decision, expected_updated_at: card.updated_at });
  expect((await decide("snooze")).status).toBe(400);
  expect((await decide("reject")).status).toBe(200);
  expect(resolved).toHaveLength(1);
  expect(resolved[0].id).toBe("live");
  const after = (await (await f.request("/api/app/feed")).json()) as import("../../app/appContract.ts").AppFeedPage;
  expect(after.items.some((item) => item.id === "approval:live")).toBe(false);
  // The run view no longer offers it either: one card, two surfaces.
  const timeline = (await (await f.request(`/api/app/runs/${encodeURIComponent(card.subject_ref.id)}`)).json()) as { approvals: unknown[] };
  expect(timeline.approvals).toEqual([]);
  createPiApprovalRequest(f.db, {
    approval_id: "timed", issue_id: f.issue, run_id: f.id, provider: "claude", status: "pending", request_type: "command",
  });
  const timedPage = (await (await f.request("/api/app/feed")).json()) as import("../../app/appContract.ts").AppFeedPage;
  expect(checkAppContract("app.feed_page.v1", timedPage)).toEqual([]);
  const timed = timedPage.items.flatMap((item) => (item.type === "card" && item.card.id === "approval:timed" ? [item.card] : []))[0];
  const row = f.db.sqlite.query<{ created_at: string }, []>("select created_at from pi_approval_requests where approval_id='timed'").get()!;
  expect(Date.parse(timed.expires_at!) - Date.parse(row.created_at)).toBe(5 * 60_000);
});
test("closed run only creates a new high-risk plan with parent facts, never resumes or retries", async () => {
  const f = await setup();
  rememberAppRun(f.db, f.id);
  f.db.sqlite.run("update issue_runs set status='succeeded',ended_at=? where run_id=?", [
    new Date().toISOString(),
    f.id,
  ]);
  const base = `/api/app/runs/${encodeURIComponent(f.id)}`;
  expect(((await (await f.request(base)).json()) as { closed: boolean }).closed).toBe(true);
  expect((await f.request(base + "/say", { text: "more", mode: "after_step" })).status).toBe(409);
  const response = await f.request(base + "/continue", { text: "再加负数测试" });
  expect(response.status).toBe(200);
  const { proposal_id } = (await response.json()) as { proposal_id: string };
  const feed = (await (await f.request("/api/app/feed")).json()) as import("../../app/appContract.ts").AppFeedPage;
  const item = feed.items.find(i => i.type === "card" && i.card.subject_ref.id === proposal_id);
  if (!item || item.type !== "card") throw new Error("continuation plan missing");
  const card = item.card;
  expect(card).toMatchObject({ kind: "decide", risk: "high", primary: { label: "开始" } });
  expect(card.facts).toContainEqual({ label: "上次 Run", value: f.id });
  expect(f.provider.messages).toHaveLength(0);
  expect(getRun(f.db, f.id as RunID)?.status).toBe("succeeded");
  expect(f.db.sqlite.query("select * from issue_runs").all()).toHaveLength(1);
});

test("comments written during the run show as labelled system entries; earlier ones stay out", async () => {
  const f = await setup();
  const { createIssueComment } = await import("../../db/repositories/issueEvents.ts");
  f.db.sqlite.run("insert into issue_events (issue_id, type, payload, created_at) values (?, 'issue.comment', ?, ?)",
    [f.issue, JSON.stringify({ author: "agent", body: "开工前的备注" }), "2000-01-01T00:00:00Z"]);
  createIssueComment(f.db, f.issue, { author: "agent", body: "顺带修 #1165 的 noindex" });
  const timeline = readAppRun(f.context, f.id);
  const comments = timeline.entries.filter(entry => entry.id.startsWith("comment:"));
  expect(comments.map(entry => [entry.kind, entry.text])).toEqual([["system", "玄武备注：顺带修 #1165 的 noindex"]]);
  expect(checkAppContract("app.run_timeline.v1", timeline)).toEqual([]);
});
