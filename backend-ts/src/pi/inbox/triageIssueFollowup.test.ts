import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createMatter, linkEntity } from "../matters/matterStore.ts";
import { appendInboxIssueFollowup } from "./triageIssueFollowup.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { listActionProposals } from "../../db/repositories/pi/actionProposals.ts";

const open = useTestDatabase("triage-issue-followup-");
const message = { event_id: 19, to_triage: true, text: "再检查登录页", ref: "e19", occurred_at: "", local_time: "",
  sender_key: "alice", sender_name: "Alice", is_self: false };

test("follow-ups go to one linked Issue, are idempotent, and do not rewrite an active run", async () => {
  const db = await open();
  db.sqlite.run(`insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at)
    values('demo','demo','/var/tmp/demo','codex',0,'','')`);
  for (const status of ["todo", "in_progress"]) {
    db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo','Issue','原文',?,'2026-12-09T00:00:00Z','2026-12-09T00:00:00Z')", [status]);
    const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
    const matter = createMatter(db, { title: "登录问题", originKind: "issue", status: "open" });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution" });
    expect(appendInboxIssueFollowup(db, matter.id, "other-project", [19], [message])).toBeNull();
    expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
    expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
    const issue = db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(issueId)!;
    if (status === "todo") expect(issue.description).toContain("> external_event:19");
    else expect(issue.description).toBe("原文");
    expect(db.sqlite.query("select id from issue_events where issue_id = ? and type = 'issue.inbox_followup.v1'").all(issueId)).toHaveLength(1);
  }
});

test("a follow-up during execution asks the owner before steering the running session", async () => {
  const db = await open();
  db.sqlite.run(`insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at)
    values('demo','demo','/var/tmp/demo','codex',0,'','')`);
  db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo','Issue','原文','in_progress','2026-12-09T00:00:00Z','2026-12-09T00:00:00Z')");
  const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
  const matter = createMatter(db, { title: "登录问题", originKind: "issue", status: "open" });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution" });
  // 没有活着的执行会话时只记事件，不出卡。
  expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
  expect(listActionProposals(db, { status: "proposed" })).toHaveLength(0);

  upsertAgentSession(db, { provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo", status: "running" });
  const later = { ...message, event_id: 20, ref: "e20", text: "按钮颜色也改成蓝色" };
  appendInboxIssueFollowup(db, matter.id, "demo", [20], [later]);
  appendInboxIssueFollowup(db, matter.id, "demo", [20], [later]);
  const proposals = listActionProposals(db, { status: "proposed" });
  expect(proposals).toHaveLength(1);
  const action = proposals[0]!.actions[0]!;
  expect(action.type).toBe("session.steer");
  expect(action.requires_approval).toBe(true);
  expect(action.payload).toMatchObject({ provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo" });
  expect(String(action.payload.prompt)).toContain("按钮颜色也改成蓝色");
  expect(String(action.payload.prompt)).toContain("Alice");
  // 只锁目标会话，不锁进度字段。
  expect(Object.keys((action.payload.expected_state as { session: object }).session).sort())
    .toEqual(["project_id", "provider", "provider_session_id", "session_key"]);
  expect(db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(issueId)!.description).toBe("原文");
});
