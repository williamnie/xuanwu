import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectMetrics, formatReport } from "./v04-metrics.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createFixtureDb(withMatters = false): string {
  const dir = mkdtempSync(join(tmpdir(), "v04-metrics-"));
  dirs.push(dir);
  const path = join(dir, "runner.db");
  const db = new Database(path);
  db.exec(`
    create table app_push_audit (id integer primary key, card_id text, device_id text, result text, created_at text);
    create table pi_action_proposals (id text primary key, actions_json text, status text, resolution text, created_at text);
    create table app_messages (id text primary key, role text, text text, created_at text);
    create table issues (id integer primary key, status text, updated_at text);
    create table issue_runs (id text primary key, issue_id integer, attempt integer, started_at text);
    create table attention_inbox_items (id integer primary key, status text, created_at text);
    create table pi_memory_items (id text primary key, scope text, kind text, source_type text, disabled integer);
    create table pi_action_events (id integer primary key, event_type text, payload_json text, created_at text);
  `);
  db.run("insert into app_push_audit values (1,'contact:app:completion-reply:i1','d1','OK','2026-12-01T10:00:00Z')");
  db.run("insert into app_push_audit values (2,'inbox:101','d1','OK','2026-12-02T10:00:00Z')");
  db.run("insert into app_push_audit values (3,'push-test','d1','OK','2026-12-02T11:00:00Z')");
  db.run("insert into pi_action_proposals values ('p1','[{\"type\":\"im.reply\"}]','approved','approved','2026-12-01T10:00:00Z')");
  db.run("insert into pi_action_proposals values ('p2','[{\"type\":\"im.reply\"}]','rejected','edited','2026-12-02T10:00:00Z')");
  db.run("insert into pi_action_proposals values ('p3','[{\"type\":\"im.reply\"}]','rejected','handled_by_user','2026-12-02T11:00:00Z')");
  db.run("insert into pi_action_proposals values ('p4','[{\"type\":\"im.reply\"}]','proposed','','2026-12-01T08:00:00Z')");
  db.run("insert into app_messages values ('m1','user','帮我把 #1216 合并部署到 dev','2026-12-01T10:00:00Z')");
  db.run("insert into app_messages values ('m2','user','帮我把家里智能鱼缸灯关了','2026-12-02T10:00:00Z')");
  db.run("insert into app_messages values ('m3','xuanwu','已关闭','2026-12-02T10:01:00Z')");
  db.run("insert into issues values (1,'done','2026-12-01T12:00:00Z')");
  db.run("insert into issue_runs values ('r1',1,2,'2026-12-01T11:00:00Z')");
  db.run("insert into attention_inbox_items values (1,'actioned','2026-12-01T10:00:00Z'),(2,'ignored','2026-12-02T10:00:00Z')");
  db.run("insert into pi_memory_items values ('k1','project','note','agent_memory_import',0),('k2','global','preference','chat',0)");
  db.run("insert into pi_action_events values (1,'brain.model_call',?,?)", [
    JSON.stringify({ purpose: "inbox_triage", model: "gpt-mini", input_tokens: 1000, output_tokens: 200 }),
    "2026-12-02T10:00:00Z"
  ]);
  if (withMatters) {
    db.exec(`
      create table matters (id text primary key, status text, redispatch_count integer, created_at text, updated_at text);
      create table matter_links (matter_id text, entity_type text, entity_id text, role text, stale_at text);
      create table matter_events (id integer primary key, kind text, needs_decision integer, decision_outcome text, created_at text);
      create table matter_intents (id integer primary key, kind text, created_at text);
    `);
    db.run("insert into matters values ('mt1','done',1,'2026-12-01T10:00:00Z','2026-12-02T10:00:00Z')");
    db.run("insert into matter_links values ('mt1','proposal','p4','draft','2026-12-02T09:00:00Z')");
    db.run("insert into matter_events values (1,'reopened',1,'decided','2026-12-02T09:30:00Z'),(2,'issue_accepted',1,'fallback','2026-12-02T10:00:00Z')");
    db.run("insert into matter_intents values (1,'owner_amendment','2026-12-02T09:10:00Z')");
  }
  db.close();
  return path;
}

test("collectMetrics computes pre-M1 baseline metrics and formats comparison report", () => {
  const baselinePath = createFixtureDb(false);
  const currentPath = createFixtureDb(true);
  const base = collectMetrics({ dbPath: baselinePath, since: "2026-11-28T00:00:00Z", until: "2026-12-05T00:00:00Z" });
  expect(base.pushes.total).toBe(2); // push-test excluded
  expect(base.pushes.action_required).toBe(1);
  expect(base.pushes.completion_only_pushes).toBe(1);
  expect(base.drafts.approved_as_is).toBe(1);
  expect(base.drafts.edited_or_corrected).toBe(1);
  expect(base.drafts.direct_send_ratio).toBe(0.5);
  expect(base.drafts.stale_or_overdue_count).toBe(1);
  expect(base.drafts.stale_source).toBe("proposal_age_proxy");
  expect(base.user_engagement.user_messages_total).toBe(2);
  expect(base.user_engagement.non_work_messages_est).toBe(1);
  expect(base.inbox_and_memory.memory_imported_code_notes_active).toBe(1);
  expect(base.inbox_and_memory.memory_total_all).toBe(2);
  expect(base.inbox_and_memory.memory_personal_preferences).toBe(1);
  expect(base.model_usage.calls_total).toBe(1);
  expect(base.matters.available).toBe(false);

  const after = collectMetrics({ dbPath: currentPath, since: "2026-11-28T00:00:00Z", until: "2026-12-05T00:00:00Z" });
  expect(after.matters.available).toBe(true);
  expect(after.drafts.stale_source).toBe("matter_links");
  expect(after.drafts.stale_or_overdue_count).toBe(1);
  expect(after.delivery_trust.matter_redispatches).toBe(1);
  expect(after.delivery_trust.matter_reopened).toBe(1);
  expect(after.delivery_trust.owner_amendments).toBe(1);
  expect(after.matters.events_by_outcome).toEqual({ decided: 1, fallback: 1 });

  const report = formatReport(after, base);
  expect(report).toContain("## 与基线对比");
  expect(report).toContain("日均推送数");
  expect(report).toContain("草稿不改直接发比例");
});
