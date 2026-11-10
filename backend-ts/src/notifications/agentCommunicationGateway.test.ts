import { afterEach, describe, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxThinking } from "@earendil-works/pi-ai/compat";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { listExternalLinksByExternal } from "../db/repositories/externalLinks.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { listSyncOutbox } from "../db/repositories/imReplyOutbox.ts";
import { listPiActionEvents, listPiNotificationIntents, savePiSoul } from "../db/repositories/pi.ts";
import {
  buildAgentCommunicationPrompt,
  parseAgentCommunicationSessionDecision,
  runAgentCommunicationGatewayOnce
} from "./agentCommunicationGateway.ts";
import { routeNotification } from "./unifiedNotificationPipeline.ts";
import {
  applyNotificationSpeaker,
  notificationPresentation,
  notificationPresentationPrompt
} from "./notificationPresentation.ts";
import { useDatabaseCleanup } from "../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("Agent-first notification communication", () => {
  test.each(["send", "suppress"] as const)("deduplicates an outage across hours and restarts until a successful %s", async (decision) => {
    let db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "done", title: "Periodic digest" });
    const fail = async () => { throw new Error("socket connection was closed unexpectedly"); };
    stage(db, issue.id, "issue_progress", "periodic digest", "outage-1");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail,
      now: new Date("2026-10-02T02:00:00Z") })).fallback).toBe(1);
    const stateDir = dirname(db.path);
    db.close();
    db = await openDatabase({ stateDir }).then(trackDatabase);
    stage(db, issue.id, "issue_progress", "periodic digest", "outage-2");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail,
      now: new Date("2026-10-02T04:00:00Z") })).fallback).toBe(0);
    stage(db, issue.id, "issue_progress", "periodic digest", "recovery");
    await runAgentCommunicationGatewayOnce(db, {
      decide: async () => ({ decision, message: decision === "send" ? "已完成。" : "", rationale: "healthy" })
    });
    stage(db, issue.id, "issue_progress", "periodic digest", "outage-3");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail,
      now: new Date("2026-10-02T04:01:00Z") })).fallback).toBe(1);
    expect(listSyncOutbox(db).filter((row) => row.created_by === "notification_agent_fallback")).toHaveLength(2);
  });

  test("recovery on another destination does not reset an ongoing outage", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "done", title: "Scoped outage" });
    const fail = async () => { throw new Error("socket closed"); };
    stage(db, issue.id, "issue_progress", "progress", "target-a-fails", false, "chat-a");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail })).fallback).toBe(1);
    stage(db, issue.id, "issue_progress", "progress", "target-b-healthy", false, "chat-b");
    await runAgentCommunicationGatewayOnce(db, {
      decide: async () => ({ decision: "suppress", message: "", rationale: "routine" })
    });
    stage(db, issue.id, "issue_progress", "progress", "target-a-still-fails", false, "chat-a");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail })).fallback).toBe(0);
    stage(db, issue.id, "issue_progress", "progress", "target-b-fails", false, "chat-b");
    expect((await runAgentCommunicationGatewayOnce(db, { decide: fail })).fallback).toBe(1);
  });

  test("scopes the authenticated Supervisor presentation to notification wording", async () => {
    const db = await fixture();
    // TD-7：名字只来自 Soul；pi_agents.name 是内部标识，不再影响显示名。
    db.sqlite.run("update pi_agents set name='石头' where id='runner-default'");
    // TD-7：措辞偏好来自 Soul；presentation 只保留确定性的显示名与语言。
    const presentation = notificationPresentation(db);
    const prompt = notificationPresentationPrompt(presentation);
    expect(presentation).toMatchObject({ display_name: "玄武 Supervisor", language: "zh-CN", verbosity: "adaptive" });
    expect(prompt).toContain("only to the wording of the JSON message field");

    savePiSoul(db, { content: "## 它是谁\n- 名字：阿青\n", expected_revision: 0 }, { actor: "test" });
    const renamed = notificationPresentation(db);
    expect(renamed.display_name).toBe("阿青");
    expect(applyNotificationSpeaker("玄武 Supervisor：任务已结束。", renamed)).toBe("阿青：任务已结束。");
    expect(buildAgentCommunicationPrompt({
      intents: [],
      now: new Date("2026-07-19T12:00:00.000Z")
    }, presentation)).toContain("This batch does not require the user. Do not ask a question");

    const issue = createIssue(db, { project_id: "demo", status: "needs_user", title: "Approval needed" });
    stage(db, issue.id, "pi_action_pending", "需要批准后才能继续。", "event-approval", true);
    expect(buildAgentCommunicationPrompt({
      intents: listPiNotificationIntents(db, { issueId: issue.id }),
      now: new Date("2026-07-19T12:00:00.000Z")
    }, presentation)).toContain("Only ask for a decision that is still outstanding after considering prior Issue exchanges.");

    // 带上标题与目标，模型才能说清是哪件事，而不是只报编号。
    const withIssue = buildAgentCommunicationPrompt({
      intents: listPiNotificationIntents(db, { issueId: issue.id }),
      now: new Date("2026-07-19T12:00:00.000Z")
    }, presentation, db);
    expect(withIssue).toContain('"issue_title": "Approval needed"');
    expect(withIssue).toContain("Never open with a bare Issue number.");
    expect(withIssue).not.toContain("give short exact reply choices");
  });

  test("accepts schema-valid notification JSON returned only as model thinking", () => {
    const message = fauxAssistantMessage(fauxThinking(JSON.stringify({
      decision: "send",
      message: "需要你决定是否继续。",
      rationale: "requires_user"
    })), { stopReason: "stop" });
    const session = {
      getLastAssistantText: () => undefined,
      state: { errorMessage: "", messages: [message] }
    } as Pick<AgentSession, "getLastAssistantText" | "state">;

    expect(parseAgentCommunicationSessionDecision(session)).toEqual({
      decision: "send",
      message: "需要你决定是否继续。",
      rationale: "requires_user"
    });
  });

  test("batches related intents and writes only the Agent message to outbox", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "in_progress", title: "Agent-first batch" });
    stage(db, issue.id, "issue_start", "started", "event-start");
    stage(db, issue.id, "issue_pending_verification", "waiting for verification", "event-verify");

    let seen = 0;
    const result = await runAgentCommunicationGatewayOnce(db, {
      decide: async ({ intents }) => {
        seen = intents.length;
        return {
          decision: "send",
          message: "这项工作已经完成检查，现在只需要你决定是否开始验收。回复“验收”或“稍后”。",
          rationale: "one human decision remains"
        };
      },
      now: new Date("2026-07-19T12:00:00.000Z")
    });

    const outbox = listSyncOutbox(db, { source: "feishu" });
    const intents = listPiNotificationIntents(db, { issueId: issue.id });
    expect(seen).toBe(2);
    expect(result).toMatchObject({ fallback: 0, groups: 1, intents: 2, queued: 1, suppressed: 0 });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.content).toContain("回复“验收”或“稍后”");
    expect(outbox[0]?.content).not.toContain("pending_verification");
    expect(listPiActionEvents(db, {
      eventType: "notification.presentation.non_actionable_question"
    })).toHaveLength(1);
    expect(listExternalLinksByExternal(db, {
      externalID: "event-start",
      externalType: "fixture_agent_communication",
      source: "feishu"
    })).toHaveLength(1);
    expect(new Set(intents.map((intent) => intent.state))).toEqual(new Set(["sent"]));
    expect(new Set(intents.map((intent) => intent.sent_outbox_id))).toEqual(new Set([outbox[0]?.id]));
  });

  test("lets the Agent suppress routine lifecycle noise", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "in_progress", title: "Routine progress" });
    stage(db, issue.id, "issue_start", "executor started", "event-routine");

    const result = await runAgentCommunicationGatewayOnce(db, {
      decide: async () => ({ decision: "suppress", message: "", rationale: "routine progress" })
    });

    expect(result).toMatchObject({ fallback: 0, queued: 0, suppressed: 1 });
    expect(listSyncOutbox(db)).toHaveLength(0);
    expect(listPiNotificationIntents(db, { issueId: issue.id })[0]).toMatchObject({
      decision: "suppress",
      error: "agent_suppressed:routine progress",
      state: "suppressed"
    });
  });

  test("does not let the Agent suppress an explicit completion watch delivery", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "done", title: "Explicit completion watch" });
    stage(db, issue.id, "automation_watch_terminal", "你订阅的工作已经完成。", "event-watch");

    const result = await runAgentCommunicationGatewayOnce(db, {
      decide: async () => ({ decision: "suppress", message: "", rationale: "routine watch completion" })
    });

    const outbox = listSyncOutbox(db, { source: "feishu" });
    expect(result).toMatchObject({ fallback: 0, queued: 1, suppressed: 0 });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.content).toBe("你订阅的工作已经完成。");
    expect(listPiNotificationIntents(db, { issueId: issue.id })[0]).toMatchObject({
      error: "",
      state: "sent",
      sent_outbox_id: outbox[0]?.id
    });
  });

  test("uses one rate-limited fallback when the Agent is unavailable", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "failed", title: "Needs a decision" });
    stage(db, issue.id, "pi_needs_user", "provider authorization expired", "event-actionable", true);

    const now = new Date("2026-07-19T12:00:00.000Z");
    const first = await runAgentCommunicationGatewayOnce(db, {
      decide: async () => { throw new Error("provider initialize timeout"); },
      now
    });
    stage(db, issue.id, "pi_needs_user", "provider still unavailable", "event-actionable-2", true);
    const second = await runAgentCommunicationGatewayOnce(db, {
      decide: async () => ({ decision: "suppress", message: "", rationale: "invalid suppression" }),
      now: new Date("2026-07-19T12:05:00.000Z")
    });

    const outbox = listSyncOutbox(db, { source: "feishu" });
    expect(first).toMatchObject({ failed: 1, fallback: 1 });
    expect(second).toMatchObject({ failed: 1, fallback: 0 });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.content).toContain("玄武 Supervisor 暂时不可用");
    expect(outbox[0]?.content).toContain("暂停 issue #1 的自动通知");
  });

  test("reports invalid structured output without claiming Stone is unavailable", async () => {
    const db = await fixture();
    const issue = createIssue(db, { project_id: "demo", status: "needs_user", title: "Invalid Agent output" });
    stage(db, issue.id, "pi_needs_user", "needs a decision", "event-invalid-output", true);

    const result = await runAgentCommunicationGatewayOnce(db, {
      decide: async () => { throw new Error("Agent returned invalid communication JSON"); },
      now: new Date("2026-07-19T13:00:00.000Z")
    });
    const outbox = listSyncOutbox(db, { source: "feishu" });

    expect(result).toMatchObject({ failed: 1, fallback: 1 });
    expect(outbox[0]?.content).toContain("自动通知格式不兼容");
    expect(outbox[0]?.content).toContain("普通聊天不受影响");
    expect(outbox[0]?.content).not.toContain("玄武 Supervisor 暂时不可用");
    expect(listPiNotificationIntents(db, { issueId: issue.id })[0]?.error)
      .toContain("agent_output_invalid:");
  });
});

function stage(
  db: RunnerDatabase,
  issueID: number,
  kind: string,
  content: string,
  eventID: string,
  requiresUser = false,
  chatID = "oc_agent_first"
): void {
  const result = routeNotification(db, {
    content,
    idempotencyKey: `fixture:${eventID}`,
    issueID,
    kind,
    notificationID: eventID,
    notificationType: "fixture_agent_communication",
    projectID: "demo",
    requiresUser,
    routes: [{ channel: "feishu", chatID }],
    severity: requiresUser ? "needs_user" : "info",
    sourceEventID: eventID,
    sourceEventType: "fixture.notification",
    summary: content
  })[0];
  expect(result).toMatchObject({ queued: true, reason: "agent_pending" });
}

async function fixture(): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "agent-communication-"));
  roots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  db.sqlite.run(`insert into projects (id, name, cwd, provider, provider_config_json, sort_order, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?)`, [
    "demo", "Demo", join(root, "project"), "codex", '{"capabilities":["issue_execution"]}', 1,
    "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"
  ]);
  return db;
}
