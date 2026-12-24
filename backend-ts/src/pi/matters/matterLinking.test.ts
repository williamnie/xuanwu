import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { repairExistingMatters, syncMatterLinks } from "./matterLinking.ts";
import { draftStaleness, appendMatterEvent, listMatters, matterForEntity, pendingMatterEvents, readMatterView, setMatterStatus, settleMatterEvent } from "./matterStore.ts";
import { matterPrompt } from "./matterPrompt.ts";

const open = useTestDatabase("matter-linking-");
const NOW = new Date("2026-12-05T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const MESSAGE = "我这里又改了一处，推到 origin/codex/landing-dev-edit 了，提交 fff6984，帮忙合一下部署 dev";

function project(db: RunnerDatabase): void {
  db.sqlite.run("insert into projects (id, name, cwd, provider, sort_order, created_at, updated_at) values ('movo-website', 'movo-website', '/tmp/m', 'codex', 1, ?, ?)", [ago(999), ago(999)]);
}
function issue(db: RunnerDatabase, id: number, status: string, hours: number, title = `issue ${id}`): void {
  db.sqlite.run("insert into issues (id, project_id, title, status, created_at, updated_at) values (?, 'movo-website', ?, ?, ?, ?)", [id, title, status, ago(hours), ago(hours)]);
}
function event(db: RunnerDatabase, id: number, content: string, self = false): void {
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, occurred_at)
    values (?, 'dingtalk', ?, ?, 'message', ?, 2, ?, ?, ?)`, [id, `x${id}`, `x${id}`, content, self ? "me" : "mh", self ? 1 : 0, ago(5)]);
}
function proposal(db: RunnerDatabase, id: string, status: string, actions: unknown[], hours = 4, evidence = ["external_event:4749"]): void {
  db.sqlite.run(`insert into pi_action_proposals (id, summary, actions_json, evidence_refs_json, target_hints_json, status, origin, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, 'inbox', ?, ?)`, [id, `提案 ${id}`, JSON.stringify(actions), JSON.stringify(evidence),
    JSON.stringify([{ kind: "project", id: "movo-website", confidence: 0.99 }]), status, ago(hours), ago(hours)]);
}
const issueCreate = (issueId: number) => ({ id: "action-1-issue-create", type: "issue.create", execution_status: "completed", result: { id: issueId }, evidence_refs: ["external_event:4749"] });

describe("syncMatterLinks", () => {
  test("one message → proposal → issue → completion draft becomes one matter with the sender's words", async () => {
    const db = await open();
    project(db);
    event(db, 4749, MESSAGE);
    issue(db, 1226, "in_progress", 4, "合并孟浩的新修改并部署到 Dev");
    proposal(db, "inbox-triage-1122-1", "approved", [issueCreate(1226)]);
    proposal(db, "inbox-completion-reply:issue:1226", "proposed", [{ type: "message.reply_draft" }], 1);

    expect(syncMatterLinks(db, { now: NOW })).toEqual({ created: 1, linked: 4 });
    const matterId = matterForEntity(db, "issue", 1226)!;
    expect(matterForEntity(db, "external_event", 4749)).toBe(matterId);
    const view = readMatterView(db, matterId)!;
    expect(view).toMatchObject({ origin_kind: "inbox_proposal", origin_ref: "inbox-triage-1122-1", project_id: "movo-website", status: "in_progress" });
    expect(view.intents).toEqual([expect.objectContaining({ requester: "dingtalk:mh", raw_quote: MESSAGE, source_ref: "external_event:4749" })]);
    expect(view.links.map((link) => `${link.entity_type}:${link.entity_id}:${link.role}`)).toEqual([
      "pi_action_proposal:inbox-triage-1122-1:origin", "external_event:4749:context", "issue:1226:execution",
      "pi_action_proposal:inbox-completion-reply:issue:1226:draft"
    ]);

    // 幂等：再跑一轮什么也不做。
    expect(syncMatterLinks(db, { now: NOW })).toEqual({ created: 0, linked: 0 });
    // 事实一变，草稿就过期。
    appendMatterEvent(db, { matterId, kind: "issue_accepted", dedupeKey: "issue:1226:accepted" });
    expect(draftStaleness(db, "pi_action_proposal", "inbox-completion-reply:issue:1226").stale).toBe(true);
  });

  test("a second proposal from the same message joins the same matter", async () => {
    const db = await open();
    project(db);
    event(db, 4749, MESSAGE);
    issue(db, 1216, "done", 6);
    issue(db, 1217, "todo", 3);
    proposal(db, "inbox-triage-1100-1", "approved", [issueCreate(1216)], 6);
    proposal(db, "inbox-triage-1101-1", "approved", [issueCreate(1217)], 3);
    syncMatterLinks(db, { now: NOW });
    expect(matterForEntity(db, "issue", 1217)).toBe(matterForEntity(db, "issue", 1216));
    expect(listMatters(db, { open: false })).toHaveLength(1);
  });

  test("skill.run proposal links its created issue into the same matter instead of spawning a duplicate loose issue matter", async () => {
    const db = await open();
    project(db);
    event(db, 9199, "海哥 我刚推送过去一个分支 mov-player-update 提交 2712044 麻烦上下 dev");
    const pendingSkillAction = {
      id: "action-1-skill-run",
      type: "skill.run",
      payload: {
        skill_id: "release-traffic-landing-pages",
        issues_preview: [{ id: "dev", project: "movo-website", title: "将 MOVO 官网 更新 2712044 部署到 Dev" }]
      },
      evidence_refs: ["external_event:9199"]
    };
    db.sqlite.run(
      `insert into pi_action_proposals (id, summary, actions_json, evidence_refs_json, target_hints_json, status, origin, created_at, updated_at)
       values ('inbox-triage-1851-1', '触发官网发布技能', ?, '["external_event:9199"]', '[]', 'proposed', 'inbox', ?, ?)`,
      [JSON.stringify([pendingSkillAction]), ago(1), ago(1)]
    );
    // 先同步出提案对应的 Matter
    syncMatterLinks(db, { now: NOW });
    const matterId = matterForEntity(db, "pi_action_proposal", "inbox-triage-1851-1")!;
    expect(matterId).toBeGreaterThan(0);
    expect(readMatterView(db, matterId)?.project_id).toBe("movo-website");

    // 批准并执行 skill.run，建出 issue #1310
    issue(db, 1310, "in_progress", 0.5, "将 MOVO 官网 更新 2712044 部署到 Dev");
    const completedSkillAction = {
      ...pendingSkillAction,
      execution_status: "completed",
      result: {
        skill_id: "release-traffic-landing-pages",
        status: "succeeded",
        issues: [{ id: "dev", project: "movo-website", title: "将 MOVO 官网 更新 2712044 部署到 Dev", issue_id: 1310, started: true }]
      }
    };
    db.sqlite.run(
      "update pi_action_proposals set status = 'approved', actions_json = ?, updated_at = ? where id = 'inbox-triage-1851-1'",
      [JSON.stringify([completedSkillAction]), NOW.toISOString()]
    );

    syncMatterLinks(db, { now: NOW });
    expect(matterForEntity(db, "issue", 1310)).toBe(matterId);
    expect(listMatters(db, { open: false })).toHaveLength(1);
  });

  test("statuses follow the source; loose issues and commitments get their own matters; old rows stay out", async () => {
    const db = await open();
    project(db);
    event(db, 10, "这个先不用管");
    event(db, 11, "帮我回一下他");
    proposal(db, "inbox-triage-1-1", "rejected", [{ type: "issue.create", execution_status: "skipped" }], 2, ["external_event:10"]);
    proposal(db, "inbox-triage-2-1", "proposed", [{ type: "message.reply_draft" }], 2, ["external_event:11"]);
    issue(db, 1300, "needs_user", 2, "小北在对话里交代的事");
    issue(db, 900, "in_progress", 24 * 30);
    db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, confidence, disabled, created_at, updated_at)
      values ('c1', 'global', '', 'commitment', '赵艺博答应修 QA-269', 'high', 0, ?, ?)`, [ago(3), ago(3)]);

    syncMatterLinks(db, { now: NOW });
    const status = (type: string, id: string | number) => readMatterView(db, matterForEntity(db, type, id)!)!.status;
    expect(matterForEntity(db, "pi_action_proposal", "inbox-triage-1-1")).toBeNull();
    expect(status("pi_action_proposal", "inbox-triage-2-1")).toBe("waiting_user");
    expect(readMatterView(db, matterForEntity(db, "pi_action_proposal", "inbox-triage-2-1")!)!.links[0].role).toBe("draft");
    expect(status("issue", 1300)).toBe("waiting_user");
    expect(status("pi_memory_item", "c1")).toBe("waiting_others");
    expect(matterForEntity(db, "issue", 900)).toBeNull();
  });
});

test("terminal sync waits for open work and records the result once", async () => {
  const db = await open();
  project(db);
  event(db, 4749, MESSAGE);
  issue(db, 1226, "todo", 4);
  proposal(db, "work", "approved", [issueCreate(1226)]);
  proposal(db, "followup", "proposed", [{ type: "message.reply_draft" }]);
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "issue", 1226)!;
  db.sqlite.run("update issues set status = 'done' where id = 1226");
  syncMatterLinks(db, { now: NOW });
  expect(readMatterView(db, matterId)?.status).not.toBe("done");
  db.sqlite.run("update pi_action_proposals set status = 'rejected', resolution = 'draft_unused' where id = 'followup'");
  repairExistingMatters(db, NOW);
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("done");
  expect(readMatterView(db, matterId)?.events.filter((event) => event.kind === "status_synced")).toHaveLength(1);
});

test("same sender and dated commitment link both source messages and preserve the original quote", async () => {
  const db = await open();
  event(db, 10, "计划回归 MOVO 安卓缺陷");
  event(db, 11, "补充检查功能边界");
  for (const [id, citation, content] of [
    ["a", "2#e10", "2026-12-09 回归 MOVO 安卓缺陷"],
    ["b", "2#external_event:11", "2026-12-09 回归 MOVO 安卓缺陷，检查边界"]
  ]) {
    db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, citation_type, citation_id, confidence, created_at, updated_at)
      values (?, 'inbox_chat', '2', 'commitment', ?, 'inbox_chat', ?, 'high', ?, ?)`, [id, content, citation, ago(2), ago(2)]);
  }
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "pi_memory_item", "a")!;
  expect(matterForEntity(db, "pi_memory_item", "b")).toBe(matterId);
  expect(matterForEntity(db, "external_event", 11)).toBe(matterId);
  expect(readMatterView(db, matterId)?.intents).toEqual([expect.objectContaining({ source_ref: "external_event:10" })]);
});

test("owner-handled proposals with a newer incoming message leave the matter open", async () => {
  const db = await open();
  event(db, 4749, MESSAGE);
  proposal(db, "handled", "proposed", [{ type: "message.reply_draft" }]);
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "pi_action_proposal", "handled")!;
  db.sqlite.run("update pi_action_proposals set status = 'rejected', resolution = 'handled_by_user' where id = 'handled'");
  appendMatterEvent(db, { matterId, kind: "new_message", dedupeKey: "new-message", now: NOW });
  repairExistingMatters(db, NOW);
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("open");
  expect(readMatterView(db, matterId)?.events.filter((event) => event.kind === "status_synced")).toHaveLength(1);
});

test("an owner-declined proposal settles the matter's earlier pending decisions so the background turn cannot redo it", async () => {
  const db = await open();
  project(db);
  event(db, 4749, MESSAGE);
  proposal(db, "declined", "proposed", [{ id: "action-1-issue-create", type: "issue.create", evidence_refs: ["external_event:4749"] }]);
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "pi_action_proposal", "declined")!;
  // 同一句原话进来时攒下的待决事件（#1288：waited_reply），还没轮到后台回合。
  appendMatterEvent(db, { matterId, kind: "waited_reply", dedupeKey: "waited", needsDecision: true, now: new Date(NOW.getTime() - 60_000) });
  expect(pendingMatterEvents(db).map((item) => item.matter_id)).toEqual([matterId]);
  db.sqlite.run("update pi_action_proposals set status = 'rejected', resolution = 'corrected', decided_by = 'user:mobile', decision_reason = 'user_ignore', updated_at = ? where id = 'declined'", [NOW.toISOString()]);
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("dropped");
  expect(pendingMatterEvents(db)).toEqual([]);
  expect(matterPrompt(db, readMatterView(db, matterId)!, [], false)).toContain("declined by the owner");
});

test("an expired proposal leaves the matter's pending decisions to the background turn", async () => {
  const db = await open();
  event(db, 4749, MESSAGE);
  proposal(db, "expired", "proposed", [{ type: "message.reply_draft" }]);
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "pi_action_proposal", "expired")!;
  appendMatterEvent(db, { matterId, kind: "waited_reply", dedupeKey: "waited", needsDecision: true, now: new Date(NOW.getTime() - 60_000) });
  db.sqlite.run("update pi_action_proposals set status = 'rejected', resolution = 'expired', updated_at = ? where id = 'expired'", [NOW.toISOString()]);
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("waiting_user");
  expect(pendingMatterEvents(db).map((item) => item.matter_id)).toEqual([matterId]);
  settleMatterEvent(db, pendingMatterEvents(db)[0]!.id, "decided", NOW);
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("dropped");
});

test("a handled proposal does not close a matter waiting for someone else", async () => {
  const db = await open();
  event(db, 4749, MESSAGE);
  proposal(db, "handled", "proposed", []);
  syncMatterLinks(db, { now: NOW });
  const matterId = matterForEntity(db, "pi_action_proposal", "handled")!;
  setMatterStatus(db, matterId, "waiting_others", NOW);
  db.sqlite.run("update pi_action_proposals set status = 'rejected', resolution = 'handled_by_user' where id = 'handled'");
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("waiting_others");
  appendMatterEvent(db, { matterId, kind: "handled_elsewhere", dedupeKey: "actual-resolution", now: NOW });
  repairExistingMatters(db, NOW);
  expect(readMatterView(db, matterId)?.status).toBe("done");
});

test("secondary dates and shared messages do not merge separate commitments", async () => {
  const db = await open();
  event(db, 10, "安排两次检查");
  for (const [id, content] of [
    ["a", "2026-12-08 检查 MOVO 安卓各会员档位权限"],
    ["b", "2026-12-09 回归 2026-12-08 发现的 MOVO 安卓缺陷"],
    ["c", "2026-12-09 集中回归 MOVO 安卓缺陷"]
  ]) {
    db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, citation_type, citation_id, confidence, created_at, updated_at)
      values (?, 'inbox_chat', '2', 'commitment', ?, 'inbox_chat', '2#e10', 'high', ?, ?)`, [id, content, ago(2), ago(2)]);
  }
  syncMatterLinks(db, { now: NOW });
  expect(matterForEntity(db, "pi_memory_item", "b")).toBe(matterForEntity(db, "pi_memory_item", "c"));
  expect(matterForEntity(db, "pi_memory_item", "a")).not.toBe(matterForEntity(db, "pi_memory_item", "b"));
});
