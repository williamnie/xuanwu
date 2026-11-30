import { afterEach, expect, test, describe } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createExternalEvent } from "../../db/repositories/externalEvents.ts";
import { createExternalLink } from "../../db/repositories/externalLinks.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { createHumanReviewRequest, reviewHumanIssue } from "../../domain/review/humanReview.ts";
import { type FeishuMessageSender, dispatchFeishuOutbox } from "./feishuOutboxDispatcherCompat.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { buildConfig } from "../../config/env.ts";
import { listSyncOutbox } from "../../db/repositories/imReplyOutbox.ts";
import { listPiNotificationIntents } from "../../db/repositories/pi.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { EventBus } from "../../events/bus.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { flushAgentCommunicationTestMessages } from "../../notifications/agentCommunicationGateway.testSupport.ts";
import { queueFeishuIssueStatusNotification, queueFeishuPiNeedsUserNotification } from "./feishuNotifications.ts";
import { observeGitHubIssue, updateGitHubIssueCase } from "../github/issueCaseStore.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";

function createTestFixture() {
  const trackDatabase = useDatabaseCleanup();

  const tempRoots: string[] = [];

  const BASE_URL = "http://127.0.0.1:3008";

  afterEach(async () => {
    while (tempRoots.length > 0) {
      const root = tempRoots.pop();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  function pendingRequiredHandoffReview(db: RunnerDatabase, issueID: number) {
    recordIssueEvent(db, issueID, "issue.handoff_policy_set.v1", {
      policy: "required",
      reason: "notification fixture"
    });
    return createHumanReviewRequest(db, issueID, {
      question: "是否接受当前验证结果？"
    });
  }

  async function fixtureDatabase(): Promise<RunnerDatabase> {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-feishu-notify-"));
    tempRoots.push(root);
    const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    db.sqlite.run(
      `insert into projects (id, name, cwd, provider, provider_config_json, sort_order, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["demo", "Demo", join(root, "project"), "codex", '{"capabilities":["issue_execution"]}', 1,
        "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
    );
    return db;
  }

  function linkedFeishuIssue(db: RunnerDatabase): number {
    const issue = createIssue(db, { project_id: "demo", title: "Feishu task", status: "triage" });
    const event = createExternalEvent(db, {
      content: "帮我修复问题",
      dedupe_key: "feishu:message:om_task",
      external_id: "om_task",
      normalized_message: { chat_id: "oc_group", message_id: "om_task" },
      source: "feishu"
    });
    createExternalLink(db, {
      conversation_id: "oc_group",
      external_event_id: event.id,
      external_type: "feishu_message",
      issue_id: issue.id,
      project_id: "demo",
      relationship: "created_issue",
      source: "feishu"
    });
    return issue.id;
  }

  class FakeFeishuSender implements FeishuMessageSender {
    calls: Array<{ receiveId: string; receiveIdType: string; text: string }> = [];

    async sendTextMessage(input: { receiveId: string; receiveIdType: string; text: string }): Promise<{ messageId: string }> {
      this.calls.push(input);
      return { messageId: `om_auto_sent_${this.calls.length}` };
    }
  }
  return { trackDatabase, tempRoots, BASE_URL, pendingRequiredHandoffReview, fixtureDatabase, linkedFeishuIssue, FakeFeishuSender };
}

const fixture = createTestFixture();
const { BASE_URL, pendingRequiredHandoffReview, fixtureDatabase, linkedFeishuIssue, FakeFeishuSender } = fixture;

describe("Feishu notification queue", () => {
  test("feedback continuation gets its own version-bound receipt after the original start and dedupes replay", async () => {
      const db = await fixtureDatabase();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { status: "in_progress" });
      const run = createIssueRun(db, issueID);
      db.sqlite.run("update issue_runs set status='succeeded', ended_at='2026-09-29' where id=?", [run.id]);
      expect(queueFeishuIssueStatusNotification(db, issueID).queued).toBe(true);
      await flushAgentCommunicationTestMessages(db);
      updateIssue(db, issueID, { status: "needs_user" });
      const request = createHumanReviewRequest(db, issueID, { question: "确认仅本地交付？", kind: "decision" });
      await reviewHumanIssue(db, issueID, { action: "accept", comment: "同意", review_request_id: request.id, review_revision: request.revision });
      expect(queueFeishuIssueStatusNotification(db, issueID, { suppressDirectStart: true }).queued).toBe(true);
      await flushAgentCommunicationTestMessages(db);
      expect(queueFeishuIssueStatusNotification(db, issueID).queued).toBe(false);
      const outbox = listSyncOutbox(db, { source: "feishu" });
      expect(outbox).toHaveLength(2);
      const receipt = outbox.find(item => item.content.includes("反馈："))!;
      expect(receipt.content).toContain("已收到");
      expect(receipt.content).toContain(request.id);
      expect(receipt.content).toContain("版本 1");
      expect(receipt.content).toContain("尚未记录反馈后的新 Run");
      expect(receipt.content).not.toContain("已启动 executor session");
      expect(receipt.content).toContain(`#/work/${encodeURIComponent(`xw:work:issues:${issueID}`)}`);
    });

  test("old review notification cannot invite an answer to a superseded version", async () => {
      const db = await fixtureDatabase();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { status: "needs_user" });
      const old = createHumanReviewRequest(db, issueID, { question: "旧问题" });
      createHumanReviewRequest(db, issueID, { question: "新问题" });
      expect(queueFeishuPiNeedsUserNotification(db, { issueId: issueID, type: "pi.needs_user", payload: JSON.stringify({ action_id: old.id, review_request_id: old.id, review_revision: old.revision }) })).toEqual({ queued: false, reason: "stale_review_request" });
      expect(listPiNotificationIntents(db, { issueId: issueID })).toHaveLength(0);
    });

  test("GitHub-managed human requests stay on GitHub unless Feishu was explicitly bound", async () => {
      const db = await fixtureDatabase();
      const issue = createIssue(db, { project_id: "demo", title: "GitHub task", status: "needs_user" });
      observeGitHubIssue(db, { nodeId: "I_notification", repositoryId: 1, repository: "acme/demo", number: 1,
        title: "GitHub task", body: "", author: "author", url: "https://github.com/acme/demo/issues/1", state: "open", stateReason: "", updatedAt: new Date().toISOString(), labels: ["xuanwu"] }, "demo");
      updateGitHubIssueCase(db, "I_notification", 1, { issue_id: issue.id, stage: "repair" });
      const config = buildConfig({ feishuDefaultChatId: "oc_default" }).integrations.feishu;
      const event = { issueId: issue.id, payload: JSON.stringify({ action_id: "github-human-request", message: "Needs decision" }), projectId: "demo", type: "pi.needs_user" };
      expect(queueFeishuPiNeedsUserNotification(db, event, { config })).toEqual({ queued: false, reason: "github_review_owns_target" });
      expect(listPiNotificationIntents(db, { issueId: issue.id })).toHaveLength(0);
      expect(listSyncOutbox(db, { source: "feishu" })).toHaveLength(0);
      config.projectMappings = [{ projectId: "demo", chatId: "oc_explicit" }];
      expect(queueFeishuPiNeedsUserNotification(db, event, { config })).toMatchObject({ queued: true });
      expect(listPiNotificationIntents(db, { issueId: issue.id })[0]?.target_chat_id).toBe("oc_explicit");
      const linkedID = linkedFeishuIssue(db);
      updateGitHubIssueCase(db, "I_notification", 1, { issue_id: linkedID });
      config.projectMappings = [];
      expect(queueFeishuPiNeedsUserNotification(db, { ...event, issueId: linkedID, payload: JSON.stringify({ action_id: "explicit-feishu-request", message: "Needs decision" }) }, { config })).toMatchObject({ queued: true });
      expect(listPiNotificationIntents(db, { issueId: linkedID })[0]?.target_chat_id).toBe("oc_group");
    });

  test("queues one approved Feishu outbox item when a linked issue is completed", async () => {
      const db = await fixtureDatabase();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { status: "done", error: "" });

      const first = queueFeishuIssueStatusNotification(db, issueID);
      const second = queueFeishuIssueStatusNotification(db, issueID);
      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });

      expect(first).toMatchObject({ queued: true, reason: "queued" });
      expect(second).toMatchObject({ queued: false, reason: "duplicate" });
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        content: expect.stringContaining("#1「Feishu task」已结束"),
        issue_id: issueID,
        status: "pending",
        target_chat_id: "oc_group"
      });
    });

  test("router rejects direct done patches without a canonical Run and does not notify", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const issueID = linkedFeishuIssue(db);
      const router = createDefaultRouter({ bus, database: db });

      const response = await router.handle(new Request(`${BASE_URL}/api/issues/${issueID}`, {
        body: JSON.stringify({ error: "", status: "done" }),
        headers: { "content-type": "application/json" },
        method: "PATCH"
      }));
      const outbox = listSyncOutbox(db, { source: "feishu" });

      expect(response.status).toBe(400);
      expect(outbox).toEqual([]);
    });

  test("human acceptance queues PI re-evaluation instead of declaring completion", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { error: "bun test passed", status: "needs_user" });
      const run = createIssueRun(db, issueID);
      db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", [
        "2026-08-01T00:00:00Z", run.id
      ]);
      const review = pendingRequiredHandoffReview(db, issueID);
      const router = createDefaultRouter({ bus, database: db });

      const response = await router.handle(new Request(`${BASE_URL}/api/issues/${issueID}/human-review-response`, {
        body: JSON.stringify({
          action: "accept",
          comment: "验收通过",
          review_request_id: review.id,
          review_revision: review.revision
        }),
        headers: { "content-type": "application/json" },
        method: "POST"
      }));
      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });

      expect(response.status).toBe(200);
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.content).not.toContain("issue #1 已完成");
    });

  test("does not dispatch a completion notice before PI re-evaluates human acceptance", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const sender = new FakeFeishuSender();
      const config = buildConfig({ feishuAppId: "cli_app_id", feishuAppSecret: "app-secret-value" });
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { error: "bun test passed", status: "needs_user" });
      const run = createIssueRun(db, issueID);
      db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", [
        "2026-08-01T00:00:00Z", run.id
      ]);
      const review = pendingRequiredHandoffReview(db, issueID);
      const router = createDefaultRouter({ bus, config, database: db, feishuSender: sender });

      const response = await router.handle(new Request(`${BASE_URL}/api/issues/${issueID}/human-review-response`, {
        body: JSON.stringify({
          action: "accept",
          comment: "验收通过",
          review_request_id: review.id,
          review_revision: review.revision
        }),
        headers: { "content-type": "application/json" },
        method: "POST"
      }));
      expect(sender.calls).toEqual([]);
      await flushAgentCommunicationTestMessages(db);
      await dispatchFeishuOutbox({ config: config.integrations.feishu, database: db, sender });
      const outbox = listSyncOutbox(db, { source: "feishu" });

      expect(response.status).toBe(200);
      expect(sender.calls).toHaveLength(1);
      expect(sender.calls[0]?.text).not.toContain("issue #1 已完成");
      expect(outbox).toHaveLength(1);
    });

  test("does not treat retired verifier metadata as a hidden notification carrier", async () => {
      const db = await fixtureDatabase();
      const issueID = linkedFeishuIssue(db);
      db.sqlite.run(
        "update issues set status='failed', workflow_snapshot_json=? where id=?",
        [JSON.stringify({ agent_role: "verifier", parent_issue_id: 815 }), issueID]
      );

      const result = queueFeishuIssueStatusNotification(db, issueID);
      await flushAgentCommunicationTestMessages(db);

      expect(result).toEqual({ queued: true, reason: "queued" });
      expect(listSyncOutbox(db, { source: "feishu" })).toHaveLength(1);
    });

  test("router dispatches unlinked failed issue notifications to the default Feishu target", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const sender = new FakeFeishuSender();
      const config = buildConfig({
        feishuAppId: "cli_app_id",
        feishuAppSecret: "app-secret-value",
        feishuDefaultChatId: "oc_default"
      });
      const issue = createIssue(db, { project_id: "demo", title: "Needs human", status: "todo" });
      createDefaultRouter({ bus, config, database: db, feishuSender: sender });
      updateIssue(db, issue.id, { error: "backend contract missing", status: "failed" });
      const queued = queueFeishuIssueStatusNotification(db, issue.id, { config: config.integrations.feishu });
      expect(sender.calls).toEqual([]);
      await flushAgentCommunicationTestMessages(db);
      await dispatchFeishuOutbox({ config: config.integrations.feishu, database: db, sender });
      const outbox = listSyncOutbox(db, { source: "feishu" });

      expect(queued).toEqual({ queued: true, reason: "queued" });
      expect(sender.calls).toEqual([{
        receiveId: "oc_default",
        receiveIdType: "chat_id",
        text: "玄武 Supervisor：#1「Needs human」没有完成。\n" +
          "原因是：backend contract missing\n" +
          "请查看 #1 的执行记录；补齐授权或信息后再重试。\n" +
          "查看：#/work/xw%3Awork%3Aissues%3A1"
      }]);
      expect(outbox[0]).toMatchObject({ feishu_message_id: "om_auto_sent_1", status: "sent" });
    });
  test("queues one Feishu needs-user draft for a linked issue and dedupes repeats", async () => {
      const db = await fixtureDatabase();
      const issueID = linkedFeishuIssue(db);
      const event = {
        issueId: issueID,
        payload: JSON.stringify({
          action_id: "needs-user-action",
          diagnosis: "provider_auth_failed",
          message: "TOKEN=secret failed at /Users/xiaobei/app.ts\n    at leak (/tmp/stack.js:1)",
          next_step: "Refresh provider credentials and retry.",
          provider: "codex",
          user_facing_message: [
            "我检查了 issue #1 的真实执行状态，确认现在需要你介入。",
            "当前状态：issue=failed；run=failed，已结束；executor session=stopped。",
            "我暂时没有继续自动重试：重试不会刷新授权状态。"
          ].join("\n")
        }),
        projectId: "demo",
        type: "pi.needs_user"
      };

      const first = queueFeishuPiNeedsUserNotification(db, event);
      const second = queueFeishuPiNeedsUserNotification(db, event);
      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });
      const intents = listPiNotificationIntents(db, { issueId: issueID });
      const text = JSON.stringify({ intents, outbox });

      expect(first).toMatchObject({ queued: true, reason: "queued" });
      expect(second).toMatchObject({ queued: false, reason: "duplicate" });
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        content: expect.stringContaining("我检查了 issue #1 的真实执行状态"),
        issue_id: issueID,
        target_chat_id: "oc_group"
      });
      expect(intents).toMatchObject([
        expect.objectContaining({
          kind: "pi_needs_user",
          sent_outbox_id: outbox[0]?.id,
          state: "sent",
          target_channel: "feishu"
        })
      ]);
      expect(text).toContain("我暂时没有继续自动重试");
      expect(text).not.toContain("Provider：");
      expect(text).not.toContain("诊断：");
      expect(text).not.toContain("secret");
      expect(text).not.toContain("/Users/xiaobei");
      expect(text).not.toContain("at leak");
    });

  test("immediately notifies the exact human review question instead of waiting for the 24h timeout", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, { status: "needs_user" });
      createDefaultRouter({ bus, database: db });
      const question = "是否接受 Node/TypeScript/PostgreSQL、OIDC、BlobStore、Provider 适配层、禁止 Mock，以及 V0.1 范围这些技术和产品取舍？";

      const request = createHumanReviewRequest(db, issueID, {
        excluded_scope: ["安装数据库", "启动完整程序"],
        kind: "decision",
        question,
        recommendation: "接受"
      }, { bus });
      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });
      const content = String(outbox[0]?.content);

      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        issue_id: issueID,
        target_chat_id: "oc_group"
      });
      expect(content).toContain(question);
      expect(content).toContain("不包含：安装数据库；启动完整程序");
      expect(content).toContain(`请求 ${request.id} · 版本 ${request.revision}`);
      expect(listPiNotificationIntents(db, { issueId: issueID })).toMatchObject([
        expect.objectContaining({
          kind: "pi_needs_user",
          source_event_id: request.id,
          state: "sent"
        })
      ]);
    });

  test("notifies the linked user when a managed executor is denied self-cancellation", async () => {
      const db = await fixtureDatabase();
      const bus = new EventBus();
      const issueID = linkedFeishuIssue(db);
      updateIssue(db, issueID, {
        codex_thread_id: "thread-self",
        codex_turn_id: "turn-self",
        status: "in_progress"
      });
      db.sqlite.run(
        `insert into issue_runs
          (id, issue_id, attempt, status, provider, provider_session_id, provider_turn_id, started_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
        ["issue-self-attempt-1", issueID, 1, "in_progress", "codex", "thread-self", "turn-self", "2026-01-01T00:00:00Z"]
      );
      const router = createDefaultRouter({ bus, database: db });

      const response = await router.handle(new Request(`${BASE_URL}/api/issues/${issueID}/cancel`, {
        body: "{}",
        headers: {
          "content-type": "application/json",
          "x-codex-client": "xuanwu-cli",
          "x-xuanwu-caller-thread-id": "thread-self",
          "x-xuanwu-managed-execution": "1"
        },
        method: "POST"
      }));
      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });
      const intents = listPiNotificationIntents(db, { issueId: issueID });

      expect(response.status).toBe(409);
      expect(getIssue(db, issueID)?.status).toBe("in_progress");
      expect(listIssueRuns(db, issueID).at(-1)).toMatchObject({ ended_at: "", status: "in_progress" });
      expect(intents).toContainEqual(expect.objectContaining({
        kind: "pi_needs_user",
        requires_user: 1,
        state: "sent",
        target_chat_id: "oc_group"
      }));
      expect(outbox).toContainEqual(expect.objectContaining({
        content: expect.stringContaining("已阻止 Issue #1 的 executor 修改自己的生命周期"),
        issue_id: issueID,
        target_chat_id: "oc_group"
      }));
    });

  test("skips Feishu needs-user notification without a linked target", async () => {
      const db = await fixtureDatabase();
      const issue = createIssue(db, { project_id: "demo", title: "Unlinked task", status: "in_progress" });

      const result = queueFeishuPiNeedsUserNotification(db, {
        issueId: issue.id,
        payload: JSON.stringify({ action_id: "needs-user-unlinked", message: "Needs user" }),
        projectId: "demo",
        type: "pi.needs_user"
      });

      expect(result).toMatchObject({ queued: false, reason: "missing_feishu_target" });
      expect(listSyncOutbox(db, { source: "feishu" })).toHaveLength(0);
    });

  test("unlinked Feishu needs-user notifications fall back to the default target", async () => {
      const db = await fixtureDatabase();
      const config = buildConfig({ feishuDefaultChatId: "oc_default" });
      const issue = createIssue(db, { project_id: "demo", title: "Unlinked task", status: "in_progress" });

      const result = queueFeishuPiNeedsUserNotification(db, {
        issueId: issue.id,
        payload: JSON.stringify({ action_id: "needs-user-default", message: "Needs user" }),
        projectId: "demo",
        type: "pi.needs_user"
      }, { config: config.integrations.feishu });

      await flushAgentCommunicationTestMessages(db);
      const outbox = listSyncOutbox(db, { source: "feishu" });
      expect(result).toMatchObject({ queued: true, reason: "queued" });
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        content: expect.stringContaining("issue #1 现在需要你处理"),
        issue_id: issue.id,
        target_chat_id: "oc_default"
      });
    });
});
