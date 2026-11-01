import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import {
  addPiRunGroupItem,
  createPiAction,
  createPiNotificationIntent,
  createPiRunGroup,
  getPiRunGroup,
  listPiNotificationIntents,
  updatePiRunGroup
} from "../../db/repositories/pi.ts";
import { buildAgentCommunicationPrompt } from "../../notifications/agentCommunicationGateway.decision.ts";
import { notificationPresentation } from "../../notifications/notificationPresentation.ts";
import { flushRunGroupDigest, runDigestFlushSchedulerOnce } from "./digestFlushScheduler.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const openFixtureDatabase = useTestDatabase();

describe("PI digest flush scheduler", () => {
  test("carries the current blocker and same-chat decision into the notification Agent prompt", async () => {
    const db = await openFixtureDatabase();
    const at = (minute: number) => `2026-11-01T04:${String(minute).padStart(2, "0")}:00Z`;
    insertIssue(db, 1001, "Plugin", "needs_user");
    createPiRunGroup(db, { id: "limited", project_id: "demo", expected_issue_count: 1 });
    addPiRunGroupItem(db, { run_group_id: "limited", issue_id: 1001 });
    createPiNotificationIntent(db, { ...lifecycleIntent("limited-route", 1001, "limited", "issue_needs_user"),
      target_chat_id: "chat" });
    const event = (type: string, payload: object, minute: number) => db.sqlite.run(
      "insert into issue_events(issue_id,type,payload,created_at) values(1001,?,?,?)", [type, JSON.stringify(payload), at(minute)]);
    db.sqlite.run(`insert into issue_runs(id,issue_id,attempt,status,error,started_at,ended_at)
      values('run',1001,1,'failed','',?,?)`, [at(15), at(18)]);
    event("issue.pi_acceptance_requested.v1", { issue_run_id: "run", provider_outcome: "failed", provider_reason: "5-hour limit" }, 18);
    event("issue.status_changed", { status: "needs_user" }, 19);
    event("issue.pi_lifecycle_decision.v1", { status: "needs_user", reason: "verification incomplete" }, 19);
    function reply(minute: number, chat: string, thread: string, content: string, user: string) {
      const entry = db.sqlite.run(`insert into external_events(source,content,dedupe_key,received_at)
        values('feishu',?,?,?)`, [user, user, at(minute)]);
      db.sqlite.run(`insert into sync_outbox(source,external_event_id,target_chat_id,target_thread_id,content,status,
        created_by,created_at,updated_at) values('feishu',?,?,?,?,'sent','im-channel-runtime',?,?)`,
        [Number(entry.lastInsertRowid), chat, thread, content, at(minute), at(minute)]);
    }
    reply(17, "chat", "", "#1001 rejected", "stale");
    reply(21, "chat", "", "**#1001 先等限额恢复**", "先等着，不重试");
    reply(22, "other", "", "#1001", "other chat");
    reply(23, "chat", "other", "#1001", "other topic");
    reply(24, "chat", "", "#10010", "different issue");
    runDigestFlushSchedulerOnce(db, { now: at(30) });
    const intent = digestIntents(listPiNotificationIntents(db, { runGroupId: "limited" }))[0]!;
    expect(JSON.parse(intent.payload_json).issues[0].reason).toContain("5-hour limit");
    expect(JSON.parse(intent.payload_json).issues[0].reason).toContain("verification incomplete");
    const prompt = () => buildAgentCommunicationPrompt({ intents: [intent], now: new Date(at(30)) },
      notificationPresentation(db), db);
    expect(prompt()).toContain("先等着，不重试");
    const direct = { ...intent, issue_id: 1001, kind: "pi_needs_user", requires_user: 1 };
    expect(buildAgentCommunicationPrompt({ intents: [direct], now: new Date(at(30)) },
      notificationPresentation(db), db)).toContain("先等着，不重试");
    for (const excluded of ["other chat", "other topic", "different issue", "#1001 rejected"]) {
      expect(prompt()).not.toContain(excluded);
    }
    reply(25, "chat", "", "#1001 收到", "恢复后再检查");
    expect(prompt().indexOf("恢复后再检查")).toBeLessThan(prompt().indexOf("先等着，不重试"));
    event("issue.status_changed", { status: "in_progress" }, 25);
    event("issue.status_changed", { status: "needs_user" }, 26);
    expect(prompt()).not.toContain("先等着，不重试");
    event("issue.pi_lifecycle_decision.v1", { status: "needs_user", reason: "new decision" }, 26);
    flushRunGroupDigest(db, { runGroupID: "limited", now: at(31) });
    const refreshed = digestIntents(listPiNotificationIntents(db, { runGroupId: "limited" })).find(row => row.flush_reason === "manual")!;
    expect(JSON.parse(refreshed.payload_json).issues[0].reason).toBe("new decision");
  });

  test("repairs a legacy deleted member only from a successful matching enqueue receipt", async () => {
    const db = await openFixtureDatabase();
    insertIssue(db, 801, "Done", "done");
    insertIssue(db, 802, "Deleted", "todo");
    createPiRunGroup(db, { id: "legacy", project_id: "demo", expected_issue_count: 2 });
    [801, 802].forEach((id) => addPiRunGroupItem(db, { run_group_id: "legacy", issue_id: id }));
    createPiNotificationIntent(db, lifecycleIntent("legacy-route", 801, "legacy", "issue_done"));
    createPiAction(db, {
      id: "legacy-enqueue",
      action_type: "issue.enqueue", project_id: "demo", issue_id: 802, status: "completed",
      payload_json: JSON.stringify({ issue_id: 802, run_group_id: "legacy" }),
      result_json: JSON.stringify({ id: 802, project_id: "demo", status: "todo" })
    });
    db.sqlite.run("delete from issues where id=802");
    const first = runDigestFlushSchedulerOnce(db, { now: "2026-10-02T10:00:00Z" });
    expect(first.flushed).toBe(1);
    expect(getPiRunGroup(db, "legacy")).toMatchObject({ expected_issue_count: 2, status: "completed" });
    const digest = digestIntents(listPiNotificationIntents(db, { runGroupId: "legacy" }))[0]!;
    expect(JSON.parse(digest.payload_json)).toMatchObject({ active_count: 0, completed_count: 1, skipped_count: 1, total_count: 2 });
    expect(runDigestFlushSchedulerOnce(db, { now: "2026-10-02T12:00:00Z" }).flushed).toBe(0);
  });

  test.each(["pending", "wrong_project", "missing_receipt", "incomplete_proof"])(
    "does not shrink missing membership from %s evidence", async (evidence) => {
      const db = await openFixtureDatabase();
      insertIssue(db, 811, "Done", "done");
      const expected = evidence === "incomplete_proof" ? 3 : 2;
      createPiRunGroup(db, { id: "incomplete", project_id: "demo", expected_issue_count: expected });
      addPiRunGroupItem(db, { run_group_id: "incomplete", issue_id: 811 });
      createPiAction(db, {
        id: "unverified-enqueue",
        action_type: "issue.enqueue", project_id: "demo", issue_id: 812,
        status: evidence === "pending" ? "pending" : "completed",
        payload_json: JSON.stringify({ issue_id: 812, run_group_id: "incomplete" }),
        result_json: JSON.stringify(evidence === "missing_receipt" ? {} : {
          id: 812, project_id: evidence === "wrong_project" ? "other" : "demo"
        })
      });
      runDigestFlushSchedulerOnce(db, { now: "2026-10-02T10:00:00Z" });
      expect(getPiRunGroup(db, "incomplete")).toMatchObject({ expected_issue_count: expected });
      expect(getPiRunGroup(db, "incomplete")?.status).not.toBe("completed");
    }
  );

  test("flushes completed run groups and marks covered lifecycle intents aggregated", async () => {
    const db = await openFixtureDatabase();
    insertIssue(db, 501, "Done A", "done");
    insertIssue(db, 502, "Done B", "needs_user");
    createPiRunGroup(db, { id: "group-completed", project_id: "demo", expected_issue_count: 2 });
    addPiRunGroupItem(db, { run_group_id: "group-completed", issue_id: 501, position: 1, enqueue_status: "completed", final_issue_status: "done" });
    addPiRunGroupItem(db, { run_group_id: "group-completed", issue_id: 502, position: 2, enqueue_status: "completed", final_issue_status: "needs_user" });
    createPiNotificationIntent(db, lifecycleIntent("life-501", 501, "group-completed", "issue_done", "pending"));

    const result = runDigestFlushSchedulerOnce(db, { now: "2026-06-18T01:00:00Z" });
    const intents = listPiNotificationIntents(db, { runGroupId: "group-completed" });

    expect(result).toEqual({ flushed: 1, scanned: 1, skipped: 0 });
    expect(digestIntents(intents)).toMatchObject([
      {
        flush_reason: "completed",
        flush_sequence: 1,
        idempotency_key: "digest:group-completed:completed:1:feishu",
        state: "ready"
      }
    ]);
    expect(JSON.parse(digestIntents(intents)[0]?.payload_json ?? "{}")).toMatchObject({
      active_count: 0,
      completed_count: 1,
      needs_user_count: 1,
      total_count: 2
    });
    expect(intents.find((intent) => intent.id === "life-501")).toMatchObject({ state: "aggregated" });
    expect(groupRow(db, "group-completed")).toMatchObject({ digest_flush_sequence: 1, status: "completed" });
  });

  test("flushes deadline and interval partial digests before later independent completed digest", async () => {
    const db = await openFixtureDatabase();
    insertIssue(db, 601, "Done", "done");
    insertIssue(db, 602, "Still active", "in_progress");
    createPiRunGroup(db, {
      id: "group-partial",
      project_id: "demo",
      expected_issue_count: 2,
      deadline_at: "2026-06-18T02:00:00Z",
      last_digest_at: "2026-06-18T01:00:00Z",
      max_interval_minutes: 30
    });
    addPiRunGroupItem(db, { run_group_id: "group-partial", issue_id: 601, position: 1, enqueue_status: "completed", final_issue_status: "done" });
    addPiRunGroupItem(db, { run_group_id: "group-partial", issue_id: 602, position: 2, enqueue_status: "completed" });
    createPiNotificationIntent(db, lifecycleIntent("life-601", 601, "group-partial", "issue_done"));

    const deadline = runDigestFlushSchedulerOnce(db, { now: "2026-06-18T02:00:00Z" });
    const interval = runDigestFlushSchedulerOnce(db, { now: "2026-06-18T02:31:00Z" });
    updatePiRunGroup(db, "group-partial", { deadline_at: "" });
    db.sqlite.run("update issues set status='done', updated_at=? where id=?", ["2026-06-18T02:40:00Z", 602]);

    const completed = runDigestFlushSchedulerOnce(db, { now: "2026-06-18T02:41:00Z" });
    const digests = digestIntents(listPiNotificationIntents(db, { runGroupId: "group-partial" }));

    expect(deadline).toEqual({ flushed: 1, scanned: 1, skipped: 0 });
    expect(interval).toEqual({ flushed: 1, scanned: 1, skipped: 0 });
    expect(completed).toEqual({ flushed: 1, scanned: 1, skipped: 0 });
    expect(digests.map((intent) => [intent.flush_reason, intent.flush_sequence, intent.state])).toEqual([
      ["partial_deadline", 1, "ready"],
      ["partial_interval", 2, "ready"],
      ["completed", 3, "ready"]
    ]);
    expect(groupRow(db, "group-partial")).toMatchObject({ digest_flush_sequence: 3, status: "completed" });
  });

  test("inherits a non-Feishu connector and target from lifecycle intents", async () => {
    const db = await openFixtureDatabase();
    insertIssue(db, 701, "Telegram done", "done");
    createPiRunGroup(db, { id: "group-telegram", project_id: "demo", expected_issue_count: 1 });
    addPiRunGroupItem(db, {
      run_group_id: "group-telegram",
      issue_id: 701,
      position: 1,
      enqueue_status: "completed",
      final_issue_status: "done"
    });
    createPiNotificationIntent(db, {
      ...lifecycleIntent("life-701", 701, "group-telegram", "issue_done"),
      target_channel: "telegram",
      target_chat_id: "-100opaque",
      target_message_id: "message-7",
      target_thread_id: "topic-1"
    });

    expect(runDigestFlushSchedulerOnce(db, { now: "2026-06-18T03:00:00Z" })).toEqual({
      flushed: 1,
      scanned: 1,
      skipped: 0
    });
    expect(digestIntents(listPiNotificationIntents(db, { runGroupId: "group-telegram" }))).toMatchObject([{
      target_channel: "telegram",
      target_chat_id: "-100opaque",
      target_message_id: "message-7",
      target_thread_id: "topic-1"
    }]);
  });
});

function lifecycleIntent(id: string, issueID: number, runGroupID: string, kind: string, state = "aggregated") {
  return {
    decision: "aggregate",
    id,
    kind,
    issue_id: issueID,
    project_id: "demo",
    run_group_id: runGroupID,
    state,
    summary: `issue ${issueID}`,
    target_channel: "feishu"
  };
}

function digestIntents(intents: ReturnType<typeof listPiNotificationIntents>) {
  return intents.filter((intent) => intent.kind === "digest");
}

function groupRow(db: RunnerDatabase, id: string) {
  return db.sqlite.query<Record<string, unknown>, [string]>(
    "select id, status, last_digest_at, digest_flush_sequence from pi_run_groups where id=?"
  ).get(id);
}

function insertIssue(db: RunnerDatabase, id: number, title: string, status: string): void {
  db.sqlite.run("insert or ignore into projects (id, name, cwd, created_at, updated_at) values (?, ?, ?, ?, ?)", [
    "demo", "Demo", `/tmp/demo-${id}`, "2026-06-18T00:00:00Z", "2026-06-18T00:00:00Z"
  ]);
  db.sqlite.run(
    "insert into issues (id, project_id, title, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    [id, "demo", title, status, "2026-06-18T00:00:00Z", "2026-06-18T00:00:00Z"]
  );
}
