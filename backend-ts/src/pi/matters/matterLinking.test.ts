import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { draftStaleness, appendMatterEvent, listMatters, matterForEntity, readMatterView } from "./matterStore.ts";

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
    expect(status("pi_action_proposal", "inbox-triage-1-1")).toBe("dropped");
    expect(status("pi_action_proposal", "inbox-triage-2-1")).toBe("waiting_user");
    expect(readMatterView(db, matterForEntity(db, "pi_action_proposal", "inbox-triage-2-1")!)!.links[0].role).toBe("draft");
    expect(status("issue", 1300)).toBe("waiting_user");
    expect(status("pi_memory_item", "c1")).toBe("waiting_others");
    expect(matterForEntity(db, "issue", 900)).toBeNull();
  });
});
