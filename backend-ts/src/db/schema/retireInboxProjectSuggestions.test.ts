import { expect, test } from "bun:test";
import { migrations } from "./index.ts";
import { runMigrations } from "../migrations.ts";
import { autonomyFixture, SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { approveAsUser, issueProposal } from "../../http/pi/inboxIssueProposal.testFixture.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createContextBundle } from "../repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem, updateAttentionInboxItemStatus } from "../repositories/intakeRuns.ts";

const setup = autonomyFixture("retire-inbox-project-");
const intent = "inbox_project_binding_suggestion";
const migrationId = "124_retire_inbox_project_suggestions";

test("批准同一会话两次提案不再产生项目建议", async () => {
  const f = await setup();
  for (let i = 0; i < 2; i++) await approveAsUser(f, issueProposal(f).id);
  expect(f.db.sqlite.query("select id from attention_inbox_items where primary_intent=?").all(intent)).toEqual([]);
  const response = await f.call("/api/command-center/inbox?limit=50");
  expect(response.status).toBe(200);
  expect(JSON.stringify(response.body)).not.toContain(intent);
  expect(projectAppFeed(f.db).page.items.filter(item => item.type === "card" && item.card.id.startsWith("binding:"))).toEqual([]);
});

test("124 关闭历史未处理建议，保留其他条目和已处理状态，迁移可重跑且两端不可见", async () => {
  const f = await setup();
  const old = new Date("2026-01-01T00:00:00Z");
  const bundle = createContextBundle(f.db, { source: SOURCE, created_by: "system", reason: "test", trigger: "continuous",
    event_refs: [f.ids.a1!], window: { from: old.toISOString(), to: old.toISOString() }, source_query: {} }, old);
  const run = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded", input_summary: {} }, old);
  const make = (primary_intent: string, status: "new" | "actioned" | "ignored" = "new") => {
    const item = createAttentionInboxItem(f.db, { source: SOURCE, bundle_id: bundle.id, intake_run_id: run.id,
      title: "历史建议", summary: "历史建议", primary_intent, suggested_actions: [], confidence: 1, evidence_refs: [`external_event:${f.ids.a1}`],
      schema_item: { inbox_chat_id: f.chats["chat-a"], project_id: "demo-project" } }, old);
    if (status !== "new") updateAttentionInboxItemStatus(f.db, item.id, status, old);
    return item.id;
  };
  const pending = make(intent), actioned = make(intent, "actioned"), ignored = make(intent, "ignored"), other = make("todo");
  expect(migrations.some(m => m.id === migrationId)).toBe(true);
  f.db.sqlite.run("delete from schema_migrations where id=?", [migrationId]);
  runMigrations(f.db.sqlite);
  expect(getAttentionInboxItem(f.db, pending)?.status).toBe("ignored");
  expect(getAttentionInboxItem(f.db, pending)?.updated_at).not.toBe(old.toISOString());
  expect(getAttentionInboxItem(f.db, actioned)?.status).toBe("actioned");
  expect(getAttentionInboxItem(f.db, ignored)?.updated_at).toBe(old.toISOString());
  expect(getAttentionInboxItem(f.db, other)?.status).toBe("new");
  const after = getAttentionInboxItem(f.db, pending);
  runMigrations(f.db.sqlite);
  expect(getAttentionInboxItem(f.db, pending)).toEqual(after);
  f.db.sqlite.run(migrations.find(m => m.id === migrationId)!.sql);
  expect(getAttentionInboxItem(f.db, pending)).toEqual(after);
  const response = await f.call("/api/command-center/inbox?limit=50");
  expect(response.status).toBe(200);
  expect(JSON.stringify(response.body)).not.toContain(intent);
  expect(projectAppFeed(f.db).page.items.some(item => item.type === "card" && item.card.id === `binding:${pending}`)).toBe(false);
});
