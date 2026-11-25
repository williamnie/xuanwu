import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { listSyncOutbox } from "../db/repositories/imReplyOutbox.ts";
import { listPiNotificationIntents } from "../db/repositories/pi.ts";
import { setAppPushActive } from "../app/appPushRecipients.ts";
import { routeNotification } from "./unifiedNotificationPipeline.ts";
import { useDatabaseCleanup } from "../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();
const roots: string[] = [];
afterEach(async () => { while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true }); });

async function fixture(withApp: boolean): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "app-primary-"));
  roots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  db.sqlite.run(`insert into projects (id, name, cwd, provider, provider_config_json, sort_order, created_at, updated_at)
    values ('demo','Demo',?,'codex','{}',1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`, [join(root, "project")]);
  if (withApp) {
    // App 在后台：没有在线租约，但登记了推送 token。
    db.sqlite.run("insert into app_devices(id,name,token_hash,created_at,scope,push_token) values('d1','phone','h1','2026-01-01T00:00:00Z','app','fcm-token')");
    setAppPushActive(db, true);
  }
  return db;
}

function needsUser(db: RunnerDatabase, issueID: number) {
  return routeNotification(db, {
    content: "这项排查需要你决定是否继续。",
    idempotencyKey: `needs_user:demo:${issueID}:hold`,
    issueID,
    kind: "pi_needs_user",
    notificationType: "feishu_pi_needs_user_notification",
    projectID: "demo",
    requiresUser: true,
    routes: [{ channel: "feishu", chatID: "oc_owner" }],
    severity: "needs_user",
    sourceEventID: `issue:${issueID}:hold`,
    sourceEventType: "pi.needs_user",
    summary: `issue #${issueID} needs user input`
  })[0]!;
}

test("with a push-capable App in the background, a needs-user notice goes to the App, not Feishu", async () => {
  const db = await fixture(true);
  const issue = createIssue(db, { project_id: "demo", status: "triage", title: "Hold" });
  expect(needsUser(db, issue.id)).toMatchObject({ queued: false });
  expect(listSyncOutbox(db)).toHaveLength(0);
  const intents = listPiNotificationIntents(db);
  expect(intents.find(intent => intent.target_channel === "feishu")).toMatchObject({ state: "suppressed", error: "app_primary_contact" });
  expect(intents.find(intent => intent.target_channel === "app")).toMatchObject({ kind: "app_contact", state: "sent" });
  const message = db.sqlite.query<{ text: string }, []>("select text from app_messages where id like 'contact:app-primary:%'").get();
  expect(message?.text).toContain(`任务 #${issue.id}`);
});

test("when the App already shows an open review card, Feishu is suppressed without a duplicate App message", async () => {
  const db = await fixture(true);
  const issue = createIssue(db, { project_id: "demo", status: "needs_user", title: "Review" });
  recordIssueEvent(db, issue.id, "issue.human_review_requested.v1", { question: "接受吗？" });
  needsUser(db, issue.id);
  expect(listPiNotificationIntents(db).find(intent => intent.target_channel === "feishu")).toMatchObject({ error: "app_primary" });
  expect(db.sqlite.query("select 1 from app_messages where id like 'contact:app-primary:%'").get()).toBeNull();
});

test("without an App device the needs-user notice still goes to Feishu", async () => {
  const db = await fixture(false);
  const issue = createIssue(db, { project_id: "demo", status: "triage", title: "Hold" });
  needsUser(db, issue.id);
  expect(listPiNotificationIntents(db).find(intent => intent.target_channel === "feishu")?.error).not.toMatch(/^app_primary/);
});
