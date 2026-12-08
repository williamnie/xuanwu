import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createMatter, linkEntity } from "../matters/matterStore.ts";
import { appendInboxIssueFollowup } from "./triageIssueFollowup.ts";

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
